// Le graphe d'un scénario (React Flow, chargé seulement sur les pages des scénarios). En édition : on déplace les
// étapes, on tire un lien d'une étape à une autre, on clique sur un lien pour le régler. Sur la page d'une exécution :
// la même carte, colorée par l'état de chaque étape. Les étapes elles-mêmes (agent, consigne) se règlent dans la liste.
import { useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  applyNodeChanges,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { END, type AgentSummary, type ScenarioLink, type ScenarioStep, type StepState } from '../api';
import { LinkFields, NODE_H, NODE_W, StepMarker, autoLayout, backLinks, isQuestion, linkText, stepLook, stepName, wasTaken, type MarkerState } from '../scenario';

type StepNodeData = { n: number | string; title: string; detail: string; marker: MarkerState; badges: string[]; selected: boolean };

function StepNode({ data }: NodeProps<Node<StepNodeData>>) {
  return (
    <div className={`flow-node${data.selected ? ' selected' : ''}`}>
      <Handle type="target" position={Position.Top} />
      {/* Sur le côté : les retours (boucles) et les liens vers « Fin », pour ne pas croiser la suite. */}
      <Handle type="target" position={Position.Right} id="cote-entree" className="flow-side-handle" />
      <StepMarker n={data.n} state={data.marker} />
      <div className="flow-node-text">
        <strong>{data.title}</strong>
        <small>{data.detail}</small>
        {data.badges.length > 0 && (
          <span className="flow-node-badges">
            {data.badges.map((b) => (
              <span key={b} className="badge muted">
                {b}
              </span>
            ))}
          </span>
        )}
      </div>
      <Handle type="source" position={Position.Bottom} />
      <Handle type="source" position={Position.Right} id="cote-sortie" className="flow-side-handle" />
    </div>
  );
}

function EndNode() {
  return (
    <div className="flow-end">
      <Handle type="target" position={Position.Left} />
      Fin
    </div>
  );
}

const nodeTypes = { step: StepNode, fin: EndNode };
// « Fin » : une pastille par lien qui y mène, à côté de son étape (plus une, libre, pour en tirer de nouveaux en édition).
const END_NODE = 'fin-du-scenario';
const endNodeOf = (index: number) => `fin-${index}`;
const short = (text: string, max = 46) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export default function ScenarioGraph({
  steps,
  links,
  agents,
  states,
  running = false,
  selectedStep,
  onStepsChange,
  onLinksChange,
  onSelectStep,
}: {
  steps: ScenarioStep[];
  links: ScenarioLink[];
  agents: AgentSummary[] | undefined;
  /** Sur la page d'une exécution : l'état de chaque étape (lecture seule). */
  states?: Record<string, StepState>;
  running?: boolean;
  selectedStep?: string | null;
  onStepsChange?: (steps: ScenarioStep[]) => void;
  onLinksChange?: (links: ScenarioLink[]) => void;
  onSelectStep?: (id: string) => void;
}) {
  const editable = !!onLinksChange;
  const back = useMemo(() => backLinks(steps, links), [steps, links]);
  const [selectedLink, setSelectedLink] = useState<number | null>(null);

  const built = useMemo((): Node[] => {
    const auto = autoLayout(steps, links);
    const nodes: Node[] = steps.map((step, i) => {
      const state = states?.[step.id];
      const look = state ? stepLook(state.status, running) : null;
      const badges = [step.forEach ? 'pour chaque' : '', state?.choice ? `« ${state.choice} »` : '', state?.items ? `${state.items.done}/${state.items.total}` : '']
        .concat(state && state.runIds.length > 1 && !step.forEach ? [`${state.runIds.length} fois`] : [])
        .filter(Boolean);
      return {
        id: step.id,
        type: 'step',
        position: step.position ?? auto.get(step.id)!,
        data: {
          n: i + 1,
          title: stepName(step, agents),
          detail: look ? look.label : short(step.task || (isQuestion(step) ? 'Question à écrire' : 'Sa tâche habituelle')),
          marker: look ? look.marker : step.agent || isQuestion(step) ? 'ready' : 'todo',
          badges,
          selected: selectedStep === step.id,
        },
      };
    });
    const placed = new Map(nodes.map((n) => [n.id, n.position]));
    const perStep = new Map<string, number>();
    links.forEach((link, i) => {
      if (link.to !== END) return;
      const source = placed.get(link.from);
      if (!source) return;
      const k = perStep.get(link.from) ?? 0;
      perStep.set(link.from, k + 1);
      nodes.push({ id: endNodeOf(i), type: 'fin', position: { x: source.x + NODE_W + 120, y: source.y + 18 + k * 40 }, data: {}, draggable: false, connectable: false });
    });
    if (editable) {
      const bottom = Math.max(...nodes.map((n) => n.position.y)) + NODE_H + 60;
      nodes.push({ id: END_NODE, type: 'fin', position: { x: NODE_W / 2 - 24, y: bottom }, data: {}, draggable: false });
    }
    return nodes;
  }, [steps, links, agents, states, running, selectedStep, editable]);

  // Les positions pendant qu'on fait glisser une étape (enregistrées dans les étapes quand on la lâche).
  const [nodes, setNodes] = useState<Node[]>(built);
  useEffect(() => setNodes(built), [built]);

  const edges: Edge[] = links.map((link, i) => {
    const isBack = back.has(link);
    const from = steps.find((s) => s.id === link.from);
    const tone = link.when === 'erreur' ? 'bad' : isBack ? 'loop' : link.when === 'choix' ? 'choice' : '';
    const taken = states ? wasTaken(link, links, states) : false;
    const side = isBack || link.to === END;
    return {
      id: `l${i}`,
      source: link.from,
      target: link.to === END ? endNodeOf(i) : link.to,
      ...(side ? { sourceHandle: 'cote-sortie' } : {}),
      ...(isBack ? { targetHandle: 'cote-entree' } : {}),
      label: linkText(link, from, isBack) || undefined,
      className: `flow-edge ${tone}${states && !taken ? ' dim' : ''}`,
      animated: states ? states[link.from]?.status === 'en_cours' : false,
      selected: selectedLink === i,
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
      ...(isBack ? { type: 'smoothstep' } : {}),
    };
  });

  const onNodesChange = (changes: NodeChange[]) => setNodes((current) => applyNodeChanges(changes, current));

  const onConnect = (connection: Connection) => {
    if (!editable || !connection.source || !connection.target) return;
    const to = connection.target === END_NODE || connection.target.startsWith('fin-') ? END : connection.target;
    const from = steps.find((s) => s.id === connection.source);
    const link: ScenarioLink = { from: connection.source, to, when: from && isQuestion(from) ? 'choix' : 'termine', ...(from && isQuestion(from) ? { choice: '' } : {}) };
    const next = [...links, link];
    if (backLinks(steps, next).has(link)) link.max = 2;
    onLinksChange!(next);
    setSelectedLink(next.length - 1);
  };

  // La hauteur suit le schéma (à peu près à taille réelle), entre deux bornes.
  const ys = built.map((n) => n.position.y);
  const height = Math.round(Math.min(640, Math.max(240, (Math.max(...ys) - Math.min(...ys) + NODE_H) * 0.9 + 80)));

  const editing = selectedLink !== null && editable ? links[selectedLink] : undefined;
  const editingFrom = editing ? steps.find((s) => s.id === editing.from) : undefined;

  return (
    <div className="flow-wrap">
      <div className="flow-canvas" style={{ height }}>
        <ReactFlow
          // Une étape de plus ou de moins : le schéma se recadre.
          key={steps.length}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStop={() => {
            // Une étape déplacée : toutes gardent leur place (le placement automatique ne les bouge plus).
            onStepsChange?.(steps.map((s) => ({ ...s, position: nodes.find((n) => n.id === s.id)?.position ?? s.position })));
          }}
          onConnect={onConnect}
          onEdgeClick={(_event, edge) => setSelectedLink(Number(edge.id.slice(1)))}
          onNodeClick={(_event, node) => steps.some((s) => s.id === node.id) && onSelectStep?.(node.id)}
          onPaneClick={() => setSelectedLink(null)}
          nodesDraggable={editable}
          nodesConnectable={editable}
          edgesFocusable={editable}
          deleteKeyCode={null}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
          minZoom={0.3}
        >
          <Background gap={22} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      {editable &&
        (editing && editingFrom ? (
          <div className="flow-link-panel">
            <span className="muted small">
              Lien depuis l’étape {steps.indexOf(editingFrom) + 1} · {stepName(editingFrom, agents)}
            </span>
            <LinkFields
              link={editing}
              from={editingFrom}
              steps={steps}
              agents={agents}
              back={back.has(editing)}
              onChange={(link) => onLinksChange!(links.map((l, i) => (i === selectedLink ? link : l)))}
              onRemove={() => {
                onLinksChange!(links.filter((_, i) => i !== selectedLink));
                setSelectedLink(null);
              }}
            />
          </div>
        ) : (
          <p className="muted small flow-hint">
            Tire un lien du bas d’une étape vers le haut d’une autre (ou vers « Fin »), clique sur un lien pour le régler, déplace les étapes à ta guise.
          </p>
        ))}
    </div>
  );
}
