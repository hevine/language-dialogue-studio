import { useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { setState, useStudio, type ExtraNode } from '../store';

const ICON: Record<ExtraNode['type'], string> = { note: '▤', script: '≡', image: '▧', audio: '♫' };

export function ExtraNodeCard({ id, data }: NodeProps) {
  const extraNodes = useStudio((s) => s.extraNodes);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(String((data as Record<string, unknown>).text ?? ''));
  const node = extraNodes.find((n) => n.id === id);
  if (!node) return null;
  const kind = (data as Record<string, unknown>).kind as ExtraNode['type'];

  const save = () => {
    setState({ extraNodes: extraNodes.map((n) => (n.id === id ? { ...n, text } : n)) });
    setEditing(false);
  };

  return (
    <div className="node-card extra-node">
      <Handle type="target" position={Position.Top} />
      <div className="node-head">
        <span className="node-step extra-step">{ICON[kind]}</span>
        <strong>{node.title}</strong>
        <button className="node-mini" onClick={() => setState({ extraNodes: extraNodes.filter((n) => n.id !== id) })} title="删除">×</button>
      </div>
      <div className="node-body">
        {editing ? (
          <>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} />
            <div className="row">
              <button className="btn btn-primary" onClick={save}>保存</button>
              <button className="btn" onClick={() => setEditing(false)}>取消</button>
            </div>
          </>
        ) : (
          <>
            <div className="extra-text">{node.text}</div>
            <button className="btn" onClick={() => setEditing(true)}>编辑</button>
          </>
        )}
      </div>
    </div>
  );
}
