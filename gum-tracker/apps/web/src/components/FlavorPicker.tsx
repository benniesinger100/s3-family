import type { FlavorLooks } from '../lib/flavors';

interface Props {
  /** Radio group name (unique per form). */
  name: string;
  label: string;
  /** Hide the label visually (it stays the group's accessible name). */
  hideLabel?: boolean;
  /** The choices in display order; null is "No flavour". */
  options: readonly (string | null)[];
  value: string | null;
  onChange: (flavor: string | null) => void;
  looks: FlavorLooks;
  size?: 'large' | 'small';
  disabled?: boolean;
}

/**
 * A segmented switch of flavours (native radio buttons, so it works with the keyboard and
 * screen readers as-is). The chosen one fills with the flavour's colour; every option also
 * carries its letter badge and name, so the choice never rests on colour alone.
 */
export function FlavorPicker({ name, label, hideLabel, options, value, onChange, looks, size = 'small', disabled }: Props) {
  return (
    <fieldset className={`flavor-picker is-${size}`} disabled={disabled}>
      <legend className={hideLabel ? 'sr-only' : 'field-label'}>{label}</legend>
      <div className="seg-group">
        {options.map((flavor) => {
          const look = looks(flavor);
          return (
            <label key={flavor ?? ''} className={`seg-option ${look.cls}`}>
              <input type="radio" name={name} value={flavor ?? ''} checked={value === flavor} onChange={() => onChange(flavor)} />
              <span className="seg-face">
                <span className={`flavor-badge ${look.cls}`} aria-hidden="true">
                  {look.badge}
                </span>
                <span className="seg-label">{look.label}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
