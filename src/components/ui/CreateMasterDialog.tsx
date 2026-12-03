import { useEffect, useId, useState, type FormEvent } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { Field } from './Field';
import { Input } from './Input';
import { Select } from './Select';

export interface MasterCreateValues {
  name: string;
  code: string;
  base: string;
}

export interface MasterCreateConfig {
  title: string;
  description?: string;
  nameLabel?: string;
  namePlaceholder?: string;
  codeLabel?: string;
  codePlaceholder?: string;
  codeHint?: string;
  baseLabel?: string;
  baseOptions?: { value: string; label: string }[];
  baseDefault?: string;
  submitLabel?: string;
  /** Names already taken; the dialog refuses a case-insensitive duplicate. */
  existingNames?: string[];
  initialName?: string;
  initialCode?: string;
  initialBase?: string;
  linkLabel?: string;
  onLink?: (values: MasterCreateValues) => void;
  onCreate: (values: MasterCreateValues) => { value?: string; error?: string };
}

interface CreateMasterDialogProps {
  open: boolean;
  config: MasterCreateConfig;
  onClose: () => void;
  onCreated?: (value: string) => void;
}

/**
 * The compact "Create new…" prompt behind every master-backed picker. It deliberately asks
 * only for what the picker needs to store a usable row; the full master screen stays one link
 * away for the rest of the fields.
 */
export function CreateMasterDialog({ open, config, onClose, onCreated }: CreateMasterDialogProps) {
  const formId = useId();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [base, setBase] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setName(config.initialName ?? '');
    setCode(config.initialCode ?? '');
    setBase(config.initialBase ?? config.baseDefault ?? config.baseOptions?.[0]?.value ?? '');
    setError('');
    // The initial values seed each opening; changing them while open would overwrite typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    // The prompt is rendered inside the master form that opened it, so the submit event would
    // bubble to that form and save it. Only this prompt may handle its own submit.
    event?.stopPropagation();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Name is required.');
      return;
    }
    const duplicate = (config.existingNames ?? []).some(
      (value) => value.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (duplicate) {
      setError(`${trimmed} already exists.`);
      return;
    }
    const result = config.onCreate({ name: trimmed, code: code.trim(), base });
    if (result.error) {
      setError(result.error);
      return;
    }
    if (!result.value) {
      setError('The new entry could not be saved.');
      return;
    }
    onCreated?.(result.value);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={config.title}
      description={config.description}
      size="sm"
      footer={
        <>
          {config.linkLabel && config.onLink ? (
            <Button
              variant="link"
              size="sm"
              className="mr-auto"
              onClick={() => config.onLink?.({ name: name.trim(), code: code.trim(), base })}
            >
              {config.linkLabel}
            </Button>
          ) : null}
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" type="submit" form={formId}>
            {config.submitLabel ?? 'Create'}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-3" onSubmit={submit}>
        <Field label={config.nameLabel ?? 'Name'} htmlFor="master-create-name" error={error}>
          <Input
            data-autofocus
            id="master-create-name"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError('');
            }}
            placeholder={config.namePlaceholder}
            aria-invalid={Boolean(error)}
          />
        </Field>
        {config.codeLabel ? (
          <Field
            label={config.codeLabel}
            htmlFor="master-create-code"
            hint={config.codeHint}
          >
            <Input
              id="master-create-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder={config.codePlaceholder}
              className="font-mono"
            />
          </Field>
        ) : null}
        {config.baseOptions?.length ? (
          <Field label={config.baseLabel ?? 'Under'} htmlFor="master-create-base">
            <Select
              id="master-create-base"
              value={base}
              onChange={(event) => setBase(event.target.value)}
            >
              {config.baseOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
      </form>
    </Dialog>
  );
}
