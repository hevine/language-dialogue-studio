import { useEffect, useState, type ReactNode } from 'react';

export function Button({ children, onClick, disabled, kind = 'default', title }: {
  children: ReactNode; onClick?: () => void; disabled?: boolean; kind?: 'default' | 'primary' | 'ghost' | 'danger'; title?: string;
}) {
  return <button className={`btn btn-${kind}`} onClick={onClick} disabled={disabled} title={title}>{children}</button>;
}

export function StatusChip({ status }: { status: string }) {
  const labels: Record<string, string> = {
    idle: '待生成', running: '推理中', awaiting: '待决策', approved: '已通过', failed: '失败',
  };
  return <span className={`chip chip-${status}`}>{labels[status] ?? status}</span>;
}

/** JSON 产物编辑器：只在用户点「编辑」时才渲染，避免大对象拖慢画布 */
export function JsonEditor({ value, onSave, onCancel }: { value: unknown; onSave: (patch: unknown) => void; onCancel: () => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [error, setError] = useState('');
  useEffect(() => { setText(JSON.stringify(value, null, 2)); }, [value]);
  return (
    <div className="json-editor">
      <textarea value={text} onChange={(event) => setText(event.target.value)} spellCheck={false} />
      {error && <div className="inline-error">{error}</div>}
      <div className="row">
        <Button kind="primary" onClick={() => {
          try { onSave(JSON.parse(text)); setError(''); } catch (err) { setError(`JSON 不合法：${String(err)}`); }
        }}>保存修改</Button>
        <Button kind="ghost" onClick={onCancel}>取消</Button>
      </div>
    </div>
  );
}

export function Banner({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' | 'error' }) {
  return <div className={`banner banner-${tone}`}>{children}</div>;
}
