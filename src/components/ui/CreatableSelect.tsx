import { useState } from 'react';
import {
  CreateMasterDialog,
  type MasterCreateConfig,
} from './CreateMasterDialog';
import { Select } from './Select';

const CREATE_VALUE = '__create_master__';

interface CreatableSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
  createLabel?: string;
  create: MasterCreateConfig;
}

/**
 * A native select whose last option opens the shared create prompt. The select is still a
 * select, so keyboard behaviour, mobile pickers and every existing test hook keep working;
 * the prompt is the only addition.
 */
export function CreatableSelect({
  id,
  value,
  onChange,
  options,
  className,
  disabled,
  ariaLabel,
  createLabel = '+ Create new…',
  create,
}: CreatableSelectProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Select
        id={id}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        className={className}
        onChange={(event) => {
          if (event.target.value === CREATE_VALUE) {
            setOpen(true);
            return;
          }
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        <option value={CREATE_VALUE}>{createLabel}</option>
      </Select>
      <CreateMasterDialog
        open={open}
        config={create}
        onClose={() => setOpen(false)}
        onCreated={(created) => onChange(created)}
      />
    </>
  );
}
