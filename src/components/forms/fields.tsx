import { TIMEZONES, currencyOptions } from "@/lib/options";

export function SelectField({
  id,
  label,
  name,
  defaultValue,
  options,
  hint,
  disabled,
}: {
  id: string;
  label: string;
  name: string;
  defaultValue?: string | number;
  options: { value: string | number; label: string }[];
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <div>
      <label htmlFor={id} className="field-label">{label}</label>
      <select id={id} name={name} defaultValue={defaultValue} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} className="field-input appearance-auto">
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      {hint && <p id={`${id}-hint`} className="field-hint">{hint}</p>}
    </div>
  );
}

export function TextField({
  id,
  label,
  name,
  defaultValue,
  placeholder,
  hint,
  required,
  type = "text",
  maxLength,
  dir,
  optionalLabel,
  pattern,
  inputMode,
}: {
  id: string;
  label: string;
  name: string;
  defaultValue?: string | null;
  placeholder?: string;
  hint?: string;
  required?: boolean;
  type?: string;
  maxLength?: number;
  dir?: "ltr" | "rtl";
  optionalLabel?: string;
  pattern?: string;
  inputMode?: "numeric" | "email" | "tel" | "text";
}) {
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {label}
        {!required && optionalLabel && <span className="ms-1.5 text-xs font-normal text-muted">({optionalLabel})</span>}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        defaultValue={defaultValue ?? ""}
        placeholder={placeholder}
        required={required}
        maxLength={maxLength}
        dir={dir}
        pattern={pattern}
        inputMode={inputMode}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className={`field-input ${dir === "ltr" ? "text-start" : ""}`}
      />
      {hint && <p id={`${id}-hint`} className="field-hint">{hint}</p>}
    </div>
  );
}

export function CurrencySelect(props: { id: string; label: string; locale: "ar" | "en"; defaultValue?: string; hint?: string; disabled?: boolean; name?: string }) {
  return <SelectField name={props.name ?? "baseCurrency"} options={currencyOptions(props.locale)} {...props} defaultValue={props.defaultValue ?? "AED"} />;
}

export function TimezoneSelect(props: { id: string; label: string; defaultValue?: string; name?: string }) {
  const tzs = props.defaultValue && !TIMEZONES.includes(props.defaultValue) ? [props.defaultValue, ...TIMEZONES] : TIMEZONES;
  return <SelectField name={props.name ?? "timezone"} options={tzs.map((z) => ({ value: z, label: z }))} {...props} defaultValue={props.defaultValue ?? "Asia/Dubai"} />;
}

export function MonthSelect(props: { id: string; label: string; months: string[]; defaultValue?: number; name?: string }) {
  return (
    <SelectField
      name={props.name ?? "fiscalYearStartMonth"}
      id={props.id}
      label={props.label}
      defaultValue={props.defaultValue ?? 1}
      options={props.months.map((m, i) => ({ value: i + 1, label: m }))}
    />
  );
}
