// Outils pour lire et écrire dans le carnet (la mémoire libre partagée avec toi).
// Écrire une nouvelle note est libre ; modifier ou supprimer une note existante passe par ta validation.
import { defineTool, z } from '../sdk.ts';

const summary = (n: { id: number; title: string; scope: string; author: string; updated_at: string }) => ({
  id: n.id,
  titre: n.title,
  portee: n.scope === 'global' ? 'globale' : 'agent',
  auteur: n.author === 'moi' ? 'utilisateur' : n.author,
  maj: n.updated_at.slice(0, 10),
});

export const carnetChercher = defineTool({
  name: 'carnet_chercher',
  description:
    'Cherche dans le carnet (notes de l’utilisateur et des agents) les notes dont le titre ou le contenu contient le texte donné. Renvoie au plus 20 notes (id, titre, extrait).',
  input: z.object({ texte: z.string().describe('Mot ou expression à chercher (insensible à la casse)') }),
  access: 'lecture',
  run: ({ texte }, ctx) => {
    const notes = ctx.notes.search(texte);
    if (notes.length === 0) return 'Aucune note trouvée.';
    return notes.map((n) => ({ ...summary(n), extrait: n.content.slice(0, 300) }));
  },
});

export const carnetLire = defineTool({
  name: 'carnet_lire',
  description: 'Lit une note complète du carnet à partir de son id.',
  input: z.object({ id: z.number().int().describe('Id de la note') }),
  access: 'lecture',
  run: ({ id }, ctx) => {
    const note = ctx.notes.get(id);
    if (!note) throw new Error(`Note n°${id} introuvable`);
    return { ...summary(note), contenu: note.content };
  },
});

export const carnetEcrire = defineTool({
  name: 'carnet_ecrire',
  description:
    'Ajoute une nouvelle note au carnet. Portée « agent » : visible par toi seul lors de tes prochaines exécutions. Portée « global » : visible par tous les agents. Écris des notes courtes, factuelles et datées si utile.',
  input: z.object({
    titre: z.string().describe('Titre court'),
    contenu: z.string().describe('Contenu en Markdown'),
    portee: z.enum(['agent', 'global']).describe('« agent » : pour toi seul ; « global » : pour tous les agents'),
  }),
  access: 'ecriture',
  run: ({ titre, contenu, portee }, ctx) => {
    const note = ctx.notes.create({ title: titre, content: contenu, scope: portee });
    return `Note n°${note.id} créée.`;
  },
});

export const carnetModifier = defineTool({
  name: 'carnet_modifier',
  description: 'Remplace le titre et/ou le contenu d’une note existante du carnet.',
  input: z.object({
    id: z.number().int(),
    titre: z.string().optional().describe('Nouveau titre (facultatif)'),
    contenu: z.string().optional().describe('Nouveau contenu complet (facultatif)'),
  }),
  access: 'validation',
  preview: ({ id, titre }, ctx) => {
    const note = ctx.notes.get(id);
    if (!note) throw new Error(`Note n°${id} introuvable`);
    return `Modifier la note n°${id} « ${note.title} »${titre && titre !== note.title ? ` (nouveau titre : « ${titre} »)` : ''}`;
  },
  run: ({ id, titre, contenu }, ctx) => {
    ctx.notes.update(id, { title: titre, content: contenu });
    return `Note n°${id} modifiée.`;
  },
});

export const carnetSupprimer = defineTool({
  name: 'carnet_supprimer',
  description: 'Supprime une note du carnet.',
  input: z.object({ id: z.number().int(), raison: z.string().describe('Pourquoi la supprimer (montré à l’utilisateur)') }),
  access: 'validation',
  preview: ({ id, raison }, ctx) => {
    const note = ctx.notes.get(id);
    if (!note) throw new Error(`Note n°${id} introuvable`);
    return `Supprimer la note n°${id} « ${note.title} » : ${raison}`;
  },
  run: ({ id }, ctx) => {
    ctx.notes.remove(id);
    return `Note n°${id} supprimée.`;
  },
});

export const carnetTools = [carnetChercher, carnetLire, carnetEcrire, carnetModifier, carnetSupprimer];
