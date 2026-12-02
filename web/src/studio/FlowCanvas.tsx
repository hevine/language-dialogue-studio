import { useEffect, useMemo } from 'react';
import {
  Background, BackgroundVariant, Controls, MiniMap, ReactFlow, useReactFlow,
  type Edge, type Node,
} from '@xyflow/react';
import { nodeTypes } from '../nodes';
import { ExtraNodeCard } from './ExtraNodeCard';
import { NODE_ORDER } from '@server/domain/types';
import { setState, useStudio } from '../store';

const POSITION: Record<string, { x: number; y: number }> = {
  scene: { x: 40, y: 40 }, concept: { x: 380, y: 40 }, script: { x: 720, y: 40 },
  storyboard: { x: 720, y: 620 }, voice: { x: 380, y: 620 }, video: { x: 40, y: 620 },
};

const allNodeTypes = { ...nodeTypes, extra: ExtraNodeCard };

function FocusController({ focusNode }: { focusNode: string | null }) {
  const { setCenter, getNode } = useReactFlow();
  useEffect(() => {
    if (!focusNode) return;
    const node = getNode(focusNode);
    if (node) {
      setCenter(node.position.x + 134, node.position.y + 150, { zoom: 1, duration: 500 });
      setState({ focusNode: null });
    }
  }, [focusNode, getNode, setCenter]);
  return null;
}

export function FlowCanvas() {
  const focusNode = useStudio((s) => s.focusNode);
  const extraNodes = useStudio((s) => s.extraNodes);
  const nodes = useMemo<Node[]>(() => [
    ...NODE_ORDER.map((kind) => ({
      id: kind, type: kind, position: POSITION[kind], data: {}, dragHandle: '.node-head',
    })),
    ...extraNodes.map((extra) => ({
      id: extra.id, type: 'extra', position: { x: extra.x, y: extra.y },
      data: { title: extra.title, text: extra.text, kind: extra.type, nodeId: extra.id },
      dragHandle: '.node-head',
    })),
  ], [extraNodes]);
  const edges = useMemo<Edge[]>(() => [
    ['scene', 'concept'], ['concept', 'script'], ['script', 'storyboard'],
    ['storyboard', 'voice'], ['voice', 'video'],
  ].map(([source, target]) => ({
    id: `${source}-${target}`, source, target, animated: true,
    style: { stroke: '#4a4a4a', strokeWidth: 2 },
  })), []);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={allNodeTypes}
      fitView
      fitViewOptions={{ padding: 0.12 }}
      minZoom={0.25}
      maxZoom={1.6}
      proOptions={{ hideAttribution: false }}
      nodesConnectable={false}
      defaultEdgeOptions={{ type: 'smoothstep' }}
    >
      <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#2E2E2E" />
      <Controls showInteractive={false} />
      <MiniMap pannable zoomable nodeColor="#08b6dd" nodeStrokeColor="#141414" maskColor="rgba(20,20,20,.72)" />
      <FocusController focusNode={focusNode} />
    </ReactFlow>
  );
}
