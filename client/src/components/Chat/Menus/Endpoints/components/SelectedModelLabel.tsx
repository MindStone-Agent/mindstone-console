import { useMemo } from 'react';
import type { Endpoint, SelectedValues } from '~/common';
import { mindStoneOnlyModelDescription } from '~/hooks/Endpoint/useMindStoneModelNames';

/**
 * What the selected-model button reads: the selected model's name and, for
 * MindStone's one agent while it is the selected model, its description
 * beside the name. The description is plain text, shown as text and never
 * parsed as markup; it is left out below the `sm` breakpoint, and where there
 * is room for only one of the two it gives way before the name does.
 */
export function SelectedModelLabel({
  displayValue,
  endpoints,
  selectedValues,
}: {
  displayValue: string;
  endpoints: Endpoint[];
  selectedValues: SelectedValues;
}) {
  const description = useMemo(
    () => mindStoneOnlyModelDescription(endpoints, selectedValues),
    [endpoints, selectedValues],
  );
  return (
    <>
      <span className="truncate text-left">{displayValue}</span>
      {description && (
        <span
          className="hidden min-w-0 shrink-[100] truncate text-left text-xs text-text-secondary sm:inline"
          data-testid="model-selector-description"
        >
          {description}
        </span>
      )}
    </>
  );
}
