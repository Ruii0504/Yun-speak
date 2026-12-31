function Toggle(props: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="qs-toggle-row flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-sm">{props.label}</div>
        {props.hint && <div className="qs-toggle-hint">{props.hint}</div>}
      </div>
      <button
        role="switch"
        aria-checked={props.value}
        aria-label={props.label}
        className="qs-toggle"
        onClick={() => props.onChange(!props.value)}
      >
        <span
          className="qs-toggle-thumb"
        />
      </button>
    </div>
  );
}
export { Toggle };
