import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '@/lib/cn';
import { inputClasses } from './Input';
import {
  CreateMasterDialog,
  type MasterCreateConfig,
} from './CreateMasterDialog';

export interface MasterComboboxOption {
  value: string;
  label: string;
  /** Extra words the filter should match (an alias, a SKU, a HSN code). */
  keywords?: string;
}

interface MasterComboboxProps {
  id: string;
  value: string;
  onChange: (text: string) => void;
  onSelect: (option: MasterComboboxOption) => void;
  options: MasterComboboxOption[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
  dataAutofocus?: boolean;
  /** Offer the typed text as a free value when the field leaves focus. */
  freeText?: boolean;
  /** Hidden datalist kept for form autofill and older harnesses. */
  datalistId?: string;
  createLabel?: string;
  create?: MasterCreateConfig;
  /** A picker whose create action is a dedicated dialog rather than the generic prompt. */
  onCreateSelect?: () => void;
}

/**
 * The searchable picker used by the voucher's party and item fields: type to filter, Enter to
 * take the active row, Escape to close, and a pinned last row that opens the same inline
 * create prompt as the plain selects.
 */
export function MasterCombobox({
  id,
  value,
  onChange,
  onSelect,
  options,
  placeholder,
  className,
  disabled,
  ariaLabel,
  dataAutofocus,
  freeText,
  datalistId,
  createLabel = '+ Create new…',
  create,
  onCreateSelect,
}: MasterComboboxProps) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [active, setActive] = useState(-1);
  const [promptOpen, setPromptOpen] = useState(false);

  useEffect(() => {
    if (!open) setQuery(value);
  }, [value, open]);

  const needle = dirty ? query.trim().toLowerCase() : '';
  const filtered = needle
    ? options.filter((option) =>
        `${option.label} ${option.keywords ?? ''}`.toLowerCase().includes(needle),
      )
    : options;
  const hasCreate = Boolean(create || onCreateSelect);
  const rowCount = filtered.length + (hasCreate ? 1 : 0);

  const activate = (index: number) => {
    if (rowCount === 0) return;
    setActive(Math.max(0, Math.min(rowCount - 1, index)));
  };

  const choose = (option: MasterComboboxOption) => {
    setQuery(option.label);
    setDirty(false);
    setOpen(false);
    setActive(-1);
    onSelect(option);
  };

  const createValue = () => {
    if (onCreateSelect) {
      setOpen(false);
      onCreateSelect();
      return;
    }
    if (create) {
      setOpen(false);
      setPromptOpen(true);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        activate(0);
      } else {
        activate(active + 1);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        activate(rowCount - 1);
      } else {
        activate(active - 1);
      }
      return;
    }
    if (event.key === 'Enter') {
      if (!open) return;
      event.preventDefault();
      if (active === filtered.length && hasCreate) {
        createValue();
        return;
      }
      const option = filtered[active >= 0 ? active : 0];
      if (option) choose(option);
      else if (hasCreate) createValue();
      return;
    }
    if (event.key === 'Escape') {
      if (!open) return;
      event.preventDefault();
      setOpen(false);
      setQuery(value);
      setDirty(false);
      setActive(-1);
      return;
    }
    if (event.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div className="relative">
      <input
        ref={inputRef}
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        data-autofocus={dataAutofocus ? true : undefined}
        autoComplete="off"
        disabled={disabled}
        value={open ? query : value}
        placeholder={placeholder}
        className={cn(inputClasses(className), 'pr-8')}
        onFocus={() => {
          if (disabled) return;
          setOpen(true);
          setQuery(value);
          setDirty(false);
          setActive(-1);
          requestAnimationFrame(() => inputRef.current?.select());
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setDirty(true);
          setOpen(true);
          setActive(-1);
          if (freeText) onChange(event.target.value);
        }}
        onBlur={() => {
          setOpen(false);
          setQuery(value);
          setDirty(false);
          setActive(-1);
        }}
        onKeyDown={onKeyDown}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground"
      >
        ▾
      </span>
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={`${ariaLabel ?? 'Options'} suggestions`}
          className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-sm border border-border bg-card py-1 shadow-lg"
        >
          {filtered.map((option, index) => (
            <li key={option.value} role="option" aria-selected={index === active}>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
                onMouseEnter={() => setActive(index)}
                className={cn(
                  'flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left text-xs transition-colors',
                  index === active ? 'bg-muted text-foreground' : 'hover:bg-muted/60',
                )}
              >
                <span className="truncate">{option.label}</span>
                {option.keywords ? (
                  <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                    {option.keywords}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
          {filtered.length === 0 ? (
            <li className="px-3 py-1.5 text-xs text-muted-foreground">No matches.</li>
          ) : null}
          {hasCreate ? (
            <li role="option" aria-selected={active === filtered.length}>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => createValue()}
                onMouseEnter={() => setActive(filtered.length)}
                className={cn(
                  'mt-1 flex w-full items-center gap-2 border-t border-border px-3 py-2 text-left text-xs text-primary transition-colors',
                  active === filtered.length ? 'bg-muted' : 'hover:bg-muted/60',
                )}
              >
                {createLabel}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      {datalistId ? (
        <datalist id={datalistId}>
          {options.map((option) => (
            <option key={option.value} value={option.value} />
          ))}
        </datalist>
      ) : null}
      {create ? (
        <CreateMasterDialog
          open={promptOpen}
          config={create}
          onClose={() => setPromptOpen(false)}
          onCreated={(created) => {
            setQuery(created);
            setDirty(false);
            setOpen(false);
            onSelect({ value: created, label: created });
          }}
        />
      ) : null}
    </div>
  );
}
