import {Button} from "./Button.js";

export function CanvasTextZoomSwitch({label, checked, disabled, onChange}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange(checked: boolean): void;
}) {
  return <span className="canvas-text-zoom-switch">
    <Button variant="ghost" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="canvas-text-zoom-track" aria-hidden="true" />{label}</Button>
  </span>;
}
