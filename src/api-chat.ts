// Routes HTTP du chat : les conversations avec l'agent principal (hive, harnais « chat »). Chaque message envoyé lance une
// exécution de cet agent ; l'interface interroge la conversation pendant qu'il travaille pour afficher ce qu'il fait.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  attachmentsOf,
  checkFiles,
  deleteConversationFiles,
  deleteFiles,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  uploadFiles,
} from './core/attachments.ts';
import { approvalsOfRuns } from './core/approvals.ts';
import { aboutRun, createConversation, deleteConversation, getConversation, listConversations } from './core/conversations.ts';
import { listEvents } from './core/journal.ts';
import { markConversationViewed } from './core/notifications.ts';
import { getAgent } from './core/registry.ts';
import { startRun, textInProgress } from './core/runner.ts';
import { childRuns, conversationRuns, getRun, type Run } from './core/runs.ts';
import { stateFor } from './core/state.ts';
import type { Attachment } from './core/types.ts';

/** L'agent qui répond dans le chat. */
export const CHAT_AGENT = 'hive';

const Id = z.object({ id: z.coerce.number().int() });
const Message = z.object({
  message: z.string().trim().min(1, 'Message vide').max(20_000),
  // Les fichiers joints, en base64 : vérifiés (type, taille) avant tout envoi à l'API Files.
  files: z
    .array(z.object({ name: z.string().trim().min(1).max(200), type: z.string().max(200), data: z.string() }))
    .max(MAX_FILES)
    .default([]),
  // Dicté en conversation vocale : la réponse sera lue à voix haute.
  voice: z.boolean().default(false),
});
/**
 * Ajouté au message que reçoit Hive en conversation vocale, sans changer le message gardé (affiché dans le chat) :
 * sa réponse sera lue à voix haute. Sur le message plutôt que dans le prompt système : passer de l'écrit à l'oral ne
 * change pas le début de la requête (cache, réflexions gardées). L'effort ne raccourcit pas la réponse : la longueur
 * se demande ici.
 */
export const VOICE_NOTE =
  '(Conversation vocale : ce message a été dicté, et ta réponse sera lue à voix haute. Réponds comme on répond à l’oral : une phrase si possible, trois au plus. La réponse d’abord (le chiffre, le oui ou le non, le nom), sans introduction, sans reprendre la question, sans détailler ni expliquer si on ne te le demande pas. Par exemple : « Tu as dépensé 47 euros en courses depuis lundi. » Si tu confies une tâche à un agent, demande-lui seulement ce qu’il faut pour répondre, pas un rapport, et ne dis pas d’où vient la réponse. S’il reste une action à valider, dis-le en quelques mots. Pas de Markdown, de liste, de tableau, d’emoji ni d’adresse web.)';

/** La personnalité de Hive (Réglages) : à l'écrit (prompt système, lu par le harnais), à l'oral (consigne vocale). */
const Personality = z.object({
  ecrit: z.string().trim().max(2000, '2 000 caractères au plus').default(''),
  oral: z.string().trim().max(2000, '2 000 caractères au plus').default(''),
});
export type Personality = z.infer<typeof Personality>;
/** Rangée dans l'état de l'agent du chat (ctx.state) : le harnais « chat » la lit sous cette clé. */
const PERSONALITY_KEY = 'personnalite';

export function getPersonality(): Personality {
  return { ecrit: '', oral: '', ...stateFor(CHAT_AGENT).get<Partial<Personality>>(PERSONALITY_KEY) };
}

/** La consigne vocale, suivie de la personnalité à l'oral si tu en as écrit une : elle a le dernier mot. */
export function voiceNote(): string {
  const { oral } = getPersonality();
  return oral ? `${VOICE_NOTE}\n(Ta personnalité à l’oral, qui passe avant ces consignes si elle les contredit : ${oral})` : VOICE_NOTE;
}
/** Une nouvelle conversation peut partir d'un rapport (« Discuter ») : l'exécution dont elle parle. */
const NewConversation = Message.extend({ aboutRunId: z.number().int().optional() });
/** Les fichiers en base64 (un tiers de plus) et le texte : au-delà, Fastify refuse le message (1 Mo par défaut). */
const BODY_LIMIT = Math.ceil((MAX_TOTAL_BYTES * 4) / 3) + 1024 * 1024;
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * Envoie les fichiers à l'API Files (après les avoir vérifiés), puis lance la réponse avec eux. Si le lancement
 * échoue, les fichiers envoyés sont supprimés : rien ne reste chez Anthropic pour un message qui n'est pas parti.
 */
async function withFiles<T>(files: z.infer<typeof Message>['files'], start: (attachments: Attachment[]) => T): Promise<T> {
  const incoming = files.map((f) => ({ name: f.name, type: f.type, data: Buffer.from(f.data, 'base64') }));
  checkFiles(incoming);
  const attachments = await uploadFiles(incoming);
  try {
    return start(attachments);
  } catch (error) {
    await deleteFiles(attachments.map((a) => a.fileId));
    throw error;
  }
}

const agentName = (id: string) => getAgent(id)?.def?.name ?? id;

/** Ce que fait l'agent en ce moment, en mots simples, d'après son journal (seulement pendant qu'il travaille). */
function activityOf(runId: number): string[] {
  const steps: string[] = [];
  for (const event of listEvents(runId)) {
    const data = (event.data ?? {}) as Record<string, any>;
    if (event.type === 'reponse_claude') {
      for (const block of (data.content ?? []) as Array<Record<string, any>>) {
        if (block.type !== 'server_tool_use') continue;
        if (block.name === 'web_search') steps.push(`Cherche sur le web : « ${block.input?.query ?? '…'} »`);
        else if (block.name === 'web_fetch') steps.push(`Lit ${hostOf(block.input?.url)}`);
      }
    } else if (event.type === 'appel_outil') {
      const name = event.title;
      if (name.startsWith('agent_')) {
        const id = name.slice('agent_'.length).replaceAll('_', '-');
        steps.push(`Confie une tâche à ${agentName(id)}`);
      } else if (name === 'carnet_ecrire') steps.push('Note dans le carnet');
      else if (name.startsWith('carnet_')) steps.push('Consulte le carnet');
      else steps.push(`Utilise ${name}`);
    }
  }
  return steps.filter((step, i) => step !== steps[i - 1]);
}

function hostOf(url: unknown): string {
  try {
    return new URL(String(url)).host;
  } catch {
    return 'une page';
  }
}

/** Coût d'une exécution, tâches confiées comprises. */
function totalCost(run: Run): number {
  return childRuns(run.id).reduce((sum, child) => sum + totalCost(child), run.cost_usd);
}

/** Une exécution et toutes les tâches confiées en dessous, à toute profondeur. */
function withDelegations(runId: number): number[] {
  return [runId, ...childRuns(runId).flatMap((child) => withDelegations(child.id))];
}

function messageView(run: Run) {
  return {
    runId: run.id,
    message: run.task,
    attachments: attachmentsOf(run.id).map(({ name, kind, size }) => ({ name, kind, size })),
    status: run.status,
    reply: run.result,
    // La réponse en train de s'écrire (en flux), seulement pendant qu'il travaille : reply reste la réponse finie.
    partial: run.status === 'en_cours' ? textInProgress(run.id) : null,
    error: run.error,
    startedAt: run.started_at,
    endedAt: run.ended_at,
    costUsd: totalCost(run),
    activity: run.status === 'en_cours' ? activityOf(run.id) : [],
    delegations: childRuns(run.id).map((child) => ({
      runId: child.id,
      agentId: child.agent_id,
      agentName: agentName(child.agent_id),
      status: child.status,
    })),
    // Les actions mises « À valider » par Hive ou les agents à qui il a confié une tâche : à décider dans la conversation.
    approvals: approvalsOfRuns(withDelegations(run.id)).map((approval) => ({ ...approval, agentName: agentName(approval.agent_id) })),
  };
}

export async function registerChatApi(app: FastifyInstance): Promise<void> {
  const chatAgent = () => {
    const agent = getAgent(CHAT_AGENT);
    if (!agent?.def) throw httpError(404, `L'agent du chat (data/agents/${CHAT_AGENT}) est introuvable ou en erreur.`);
    return { id: agent.id, name: agent.def.name };
  };

  app.get('/api/conversations', async () => listConversations());

  app.get('/api/chat/personnalite', async () => getPersonality());

  app.put('/api/chat/personnalite', async (req) => {
    const personality = Personality.parse(req.body);
    stateFor(CHAT_AGENT).set(PERSONALITY_KEY, personality);
    return personality;
  });

  app.get('/api/conversations/:id', async (req) => {
    const { id } = Id.parse(req.params);
    const conversation = getConversation(id);
    if (!conversation) throw httpError(404, `Conversation n°${id} introuvable`);
    // La page est à l'écran : pas besoin de notifier la réponse qui arrive.
    if ((req.query as { visible?: string }).visible === '1') markConversationViewed(id);
    const messages = conversationRuns(id).map(messageView);
    const about = aboutRun(conversation.about_run_id);
    return {
      conversation,
      agent: chatAgent(),
      // Sans le texte du rapport : la page affiche d'où vient la conversation, avec un lien vers l'exécution.
      about: about && { runId: about.runId, agentId: about.agentId, agentName: about.agentName, task: about.task, startedAt: about.startedAt },
      messages,
      busy: messages.some((m) => m.status === 'en_cours'),
    };
  });

  // Nouvelle conversation, avec son premier message.
  app.post('/api/conversations', { bodyLimit: BODY_LIMIT }, async (req) => {
    const { message, files, aboutRunId, voice } = NewConversation.parse(req.body);
    const agent = chatAgent();
    if (aboutRunId !== undefined) {
      const run = getRun(aboutRunId);
      if (!run) throw httpError(404, `Exécution n°${aboutRunId} introuvable`);
      if (run.status !== 'termine' || !run.result) throw httpError(400, `L’exécution n°${aboutRunId} n’a pas de rapport.`);
    }
    return withFiles(files, (attachments) => {
      const conversation = createConversation(agent.id, message, aboutRunId);
      const { runId } = startRun(agent.id, {
        trigger: 'chat',
        task: message,
        conversationId: conversation.id,
        attachments,
        extra: voice ? voiceNote() : undefined,
        effort: voice ? 'low' : undefined,
      });
      return { id: conversation.id, runId };
    });
  });

  app.post('/api/conversations/:id/messages', { bodyLimit: BODY_LIMIT }, async (req) => {
    const { id } = Id.parse(req.params);
    const { message, files, voice } = Message.parse(req.body);
    // Un message à la fois : le suivant part de l'historique enregistré à la fin de la réponse précédente.
    const check = () => {
      const conversation = getConversation(id);
      if (!conversation) throw httpError(404, `Conversation n°${id} introuvable`);
      if (conversationRuns(id).some((run) => run.status === 'en_cours')) throw httpError(409, 'Attends la fin de la réponse en cours.');
      return conversation;
    };
    check(); // avant d'envoyer les fichiers…
    return withFiles(files, (attachments) => {
      // …et de nouveau après : pendant l'envoi, un autre message a pu partir.
      const conversation = check();
      const { runId } = startRun(conversation.agent_id, {
        trigger: 'chat',
        task: message,
        conversationId: id,
        attachments,
        extra: voice ? voiceNote() : undefined,
        effort: voice ? 'low' : undefined,
      });
      return { runId };
    });
  });

  app.delete('/api/conversations/:id', async (req) => {
    const { id } = Id.parse(req.params);
    // Les fichiers d'abord : une fois la conversation supprimée, ses exécutions ne mènent plus à elle.
    await deleteConversationFiles(id);
    deleteConversation(id);
    return { ok: true };
  });
}
