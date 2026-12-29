import { useCallback, useMemo } from 'react';
import { Pin, PinOff } from 'lucide';
import { MorphIcon, Spinner, TooltipAnchor } from '@librechat/client';
import { ComboboxGroup, ComboboxGroupLabel, VisuallyHidden } from '@ariakit/react';
import { CheckCircle2, MousePointerClick, Plus, SettingsIcon } from 'lucide-react';
import {
  SystemRoles,
  EModelEndpoint,
  isAgentsEndpoint,
  isAssistantsEndpoint,
} from 'librechat-data-provider';
import type { TModelSpec } from 'librechat-data-provider';
import type { Endpoint } from '~/common';
import {
  MINDSTONE_ENDPOINT,
  isOwnAgentModel,
  mindStoneOnlyModel,
} from '~/hooks/Endpoint/useMindStoneModelNames';
import { renderEndpointModels, VIRTUALIZE_THRESHOLD } from './EndpointModelItem';
import { CustomMenu as Menu, CustomMenuItem as MenuItem } from '../CustomMenu';
import { useAuthContext, useFavorites, useLocalize } from '~/hooks';
import { filterModels, shouldRenderEndpointOption } from '../utils';
import { useModelSelectorContext } from '../ModelSelectorContext';
import VirtualizedModelList from './VirtualizedModelList';
import { ModelSpecItem } from './ModelSpecItem';
import useActiveItem from '../useActiveItem';
import { cn } from '~/utils';

interface EndpointItemProps {
  endpoint: Endpoint;
  endpointIndex: number;
}

const SettingsButton = ({
  endpoint,
  className,
  handleOpenKeyDialog,
}: {
  endpoint: Endpoint;
  className?: string;
  handleOpenKeyDialog: (endpoint: EModelEndpoint, e: React.MouseEvent) => void;
}) => {
  const localize = useLocalize();
  const text = localize('com_endpoint_config_key');

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!endpoint.value) {
      return;
    }
    e.stopPropagation();
    handleOpenKeyDialog(endpoint.value as EModelEndpoint, e);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (endpoint.value) {
        handleOpenKeyDialog(endpoint.value as EModelEndpoint, e as unknown as React.MouseEvent);
      }
    }
  };

  return (
    <button
      type="button"
      id={`endpoint-${endpoint.value}-settings`}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={cn(
        'group/button flex items-center gap-1.5 rounded-md px-1.5',
        'text-text-secondary transition-colors duration-150',
        'hover:bg-surface-tertiary hover:text-text-primary',
        'focus-visible:bg-surface-tertiary focus-visible:text-text-primary',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-text-primary focus-visible:ring-offset-1',
        className,
      )}
      aria-label={`${text} ${endpoint.label}`}
    >
      <SettingsIcon className="size-4 shrink-0" aria-hidden="true" />
      <span
        aria-hidden="true"
        className={cn(
          'grid overflow-hidden transition-[grid-template-columns,opacity] duration-150 ease-out',
          'grid-cols-[0fr] opacity-0',
          'group-hover/button:grid-cols-[1fr] group-hover/button:opacity-100',
          'group-focus-visible/button:grid-cols-[1fr] group-focus-visible/button:opacity-100',
        )}
      >
        <span className="min-w-0 truncate pr-0.5">{text}</span>
      </span>
    </button>
  );
};

/**
 * The pin on the row of MindStone's one agent: that row has no menu of model rows,
 * which is where the pin of a model is otherwise. It pins or unpins the agent as a
 * favourite and never selects it. Mounted for that row only, so `useFavorites` is
 * not subscribed once per endpoint.
 */
const OnlyModelPin = ({
  endpoint,
  modelId,
  isActive,
}: {
  endpoint: Endpoint;
  modelId: string;
  /** The row is the menu's active item: the pin is then in the tab order. */
  isActive: boolean;
}) => {
  const localize = useLocalize();
  const { isFavoriteModel, toggleFavoriteModel } = useFavorites();
  const isFavorite = isFavoriteModel(modelId, endpoint.value);
  const toggle = () => toggleFavoriteModel({ model: modelId, endpoint: endpoint.value });

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    toggle();
  };

  // As the settings button on these rows: the key acts here and does not reach the row.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      toggle();
    }
  };

  // A browser that clicks a button when Space is released would toggle a second time.
  const handleKeyUp = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <button
      type="button"
      tabIndex={isActive ? 0 : -1}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      aria-label={isFavorite ? localize('com_ui_unpin') : localize('com_ui_pin')}
      className={cn(
        'rounded-md p-1 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring-primary',
        isFavorite
          ? 'visible'
          : // As on a model row: in view for touch, hidden until hover or focus where a pointer can hover.
            'group-focus-within:visible group-hover:visible group-data-[active-item]:visible [@media(hover:hover)]:invisible',
      )}
    >
      <MorphIcon icon={isFavorite ? PinOff : Pin} className="h-4 w-4 text-text-secondary" />
    </button>
  );
};

/**
 * New agent, the last row of an Admin's MindStone agent picker (#250). It opens the New agent
 * dialog, which its host keeps outside the menu: choosing the row closes the menu. It is never
 * disabled; when the install can't make an agent, the dialog says why.
 */
const MindStoneNewAgentRow = () => {
  const localize = useLocalize();
  const { openNewAgent } = useModelSelectorContext();
  return (
    <MenuItem
      id="endpoint-MindStone-new-agent"
      onClick={openNewAgent}
      className="flex w-full cursor-pointer items-center gap-2 py-2 text-sm"
      data-testid="mindstone-new-agent"
    >
      <Plus className="size-4 shrink-0" aria-hidden="true" />
      <span className="truncate text-left">{localize('com_mindstone_agents_new')}</span>
    </MenuItem>
  );
};

/**
 * Lazily-rendered content for an endpoint submenu. By extracting this into a
 * separate component, the expensive model-list rendering (and per-item hooks
 * such as MutationObservers in EndpointModelItem) only runs when the submenu
 * is actually mounted — which Ariakit defers via `unmountOnHide`.
 */
function EndpointMenuContent({
  endpoint,
  endpointIndex,
  isAdmin,
}: {
  endpoint: Endpoint;
  endpointIndex: number;
  /** An Admin's MindStone menu is the agent picker: its agents under "Your agents", then New agent. */
  isAdmin: boolean;
}) {
  const localize = useLocalize();
  const { agentsMap, assistantsMap, modelSpecs, selectedValues, endpointSearchValues } =
    useModelSelectorContext();
  const { modelSpec: selectedSpec } = selectedValues;
  const searchValue = endpointSearchValues[endpoint.value] || '';

  const endpointSpecs = useMemo(() => {
    if (!modelSpecs || !modelSpecs.length) {
      return [];
    }
    return modelSpecs.filter((spec: TModelSpec) => spec.group === endpoint.value);
  }, [modelSpecs, endpoint.value]);

  if (isAssistantsEndpoint(endpoint.value) && endpoint.models === undefined) {
    return (
      <div
        className="flex items-center justify-center p-2"
        role="status"
        aria-label={localize('com_ui_loading')}
      >
        <Spinner aria-hidden="true" />
      </div>
    );
  }

  const filteredModels = searchValue
    ? filterModels(
        endpoint,
        (endpoint.models || []).map((model) => model.name),
        searchValue,
        agentsMap,
        assistantsMap,
      )
    : null;
  const renderedModels = filteredModels ?? endpoint.models?.map((model) => model.name) ?? [];

  /**
   * Once the model list is windowed, the DOM no longer holds every option, so a screen
   * reader would infer position and total from the mounted slice alone. Declare them
   * explicitly across the whole listbox — mixing declared and inferred values within one
   * set is worse than either — and leave them off entirely when nothing is virtualized.
   */
  const precedingOptionCount = endpointSpecs.length;
  const isVirtualized = renderedModels.length > VIRTUALIZE_THRESHOLD;
  const listboxSetSize = isVirtualized ? precedingOptionCount + renderedModels.length : undefined;
  const isMindStone = endpoint.value === MINDSTONE_ENDPOINT;
  const agentPicker = isAdmin && isMindStone;
  /**
   * The caller's own agents (console #268), which the gateway lists to their owner only. For an Admin they follow
   * the configured agents in "Your agents"; for anyone else they are the "Your agents" group, after the agents
   * the caller may use that aren't theirs. A list long enough to be windowed is kept as one list.
   */
  const ownModels = isMindStone ? renderedModels.filter(isOwnAgentModel) : [];
  const otherModels =
    ownModels.length > 0
      ? renderedModels.filter((model) => !isOwnAgentModel(model))
      : renderedModels;
  const ownGroup = !agentPicker && ownModels.length > 0 && !isVirtualized;

  const yourAgents = (rows: React.ReactNode) => (
    <ComboboxGroup data-testid="mindstone-your-agents">
      <ComboboxGroupLabel className="cursor-default px-2 pb-1 pt-2 text-xs font-medium text-text-secondary">
        {localize('com_mindstone_picker_your_agents')}
      </ComboboxGroupLabel>
      {rows}
    </ComboboxGroup>
  );
  const modelRows = (rows: string[], preceding: number) => (
    <EndpointModels
      endpoint={endpoint}
      renderedModels={rows}
      endpointIndex={endpointIndex}
      searchValue={searchValue}
      precedingOptionCount={preceding}
    />
  );

  let models: React.ReactNode;
  if (agentPicker) {
    models = yourAgents(modelRows([...otherModels, ...ownModels], precedingOptionCount));
  } else if (ownGroup) {
    models = (
      <>
        {modelRows(otherModels, precedingOptionCount)}
        {yourAgents(modelRows(ownModels, precedingOptionCount + otherModels.length))}
      </>
    );
  } else {
    models = modelRows(renderedModels, precedingOptionCount);
  }

  return (
    <>
      {endpointSpecs.map((spec: TModelSpec, specIndex: number) => (
        <ModelSpecItem
          key={spec.name}
          spec={spec}
          isSelected={selectedSpec === spec.name}
          posInSet={isVirtualized ? specIndex + 1 : undefined}
          setSize={listboxSetSize}
        />
      ))}
      {models}
      {/* Last, whatever the search: it is not an agent, so the search never hides it. */}
      {agentPicker && <MindStoneNewAgentRow />}
    </>
  );
}

/**
 * Owns the model rows for one endpoint. `useFavorites` is called once here rather
 * than inside each row: it opens a jotai subscription, a React Query subscription
 * and a mutation per call site, which at agent-list scale was thousands of live
 * subscriptions for one dropdown.
 */
function EndpointModels({
  endpoint,
  renderedModels,
  endpointIndex,
  searchValue,
  precedingOptionCount,
}: {
  endpoint: Endpoint;
  renderedModels: string[];
  endpointIndex: number;
  searchValue: string;
  precedingOptionCount: number;
}) {
  const { isFavoriteModel, toggleFavoriteModel, isFavoriteAgent, toggleFavoriteAgent } =
    useFavorites();
  const isAgent = isAgentsEndpoint(endpoint.value);

  const isFavorite = useCallback(
    (modelId: string) =>
      isAgent ? isFavoriteAgent(modelId) : isFavoriteModel(modelId, endpoint.value),
    [isAgent, isFavoriteAgent, isFavoriteModel, endpoint.value],
  );
  const onToggleFavorite = useCallback(
    (modelId: string) => {
      if (isAgent) {
        toggleFavoriteAgent(modelId);
      } else {
        toggleFavoriteModel({ model: modelId, endpoint: endpoint.value });
      }
    },
    [isAgent, toggleFavoriteAgent, toggleFavoriteModel, endpoint.value],
  );

  const models = useMemo(() => endpoint.models ?? [], [endpoint.models]);
  const globalByName = useMemo(
    () => new Map(models.map((model) => [model.name, model.isGlobal ?? false])),
    [models],
  );

  if (!renderedModels.length) {
    return null;
  }

  if (renderedModels.length > VIRTUALIZE_THRESHOLD) {
    return (
      /**
       * Keyed on the filter so a new result set starts at the top. `Grid` keeps its
       * scroll offset across prop changes and, when the row count shrinks, clamps it to
       * `totalRowsHeight - height` — the END of the shorter list. Without this a user who
       * scrolled deep and then searched would land on the tail matches, with only those
       * rows mounted and therefore reachable by keyboard.
       */
      <VirtualizedModelList
        key={searchValue}
        endpoint={endpoint}
        modelIds={renderedModels}
        globalByName={globalByName}
        isFavorite={isFavorite}
        onToggleFavorite={onToggleFavorite}
        endpointIndex={endpointIndex}
        precedingOptionCount={precedingOptionCount}
      />
    );
  }

  return renderEndpointModels(endpoint, models, renderedModels, endpointIndex, {
    isFavorite,
    onToggleFavorite,
  });
}

export function EndpointItem({ endpoint, endpointIndex }: EndpointItemProps) {
  const localize = useLocalize();
  const {
    modelSpecs,
    selectedValues,
    handleSelectModel,
    handleOpenKeyDialog,
    handleSelectEndpoint,
    endpointSearchValues,
    setEndpointSearchValue,
    endpointRequiresUserKey,
  } = useModelSelectorContext();
  const { endpoint: selectedEndpoint, modelSpec: selectedSpec } = selectedValues;
  const { user } = useAuthContext();
  /** Shown or not only: making an agent is refused to anyone else by the Console's admin proxy. */
  const isAdmin = user?.role === SystemRoles.ADMIN;

  const searchValue = endpointSearchValues[endpoint.value] || '';
  const isUserProvided = useMemo(
    () => endpointRequiresUserKey(endpoint.value),
    [endpointRequiresUserKey, endpoint.value],
  );

  const isAssistantsNotLoaded =
    isAssistantsEndpoint(endpoint.value) && endpoint.models === undefined;
  const { ref: itemRef, isActive } = useActiveItem<HTMLDivElement>();

  // MindStone with one agent: the row selects it, with no menu of one inside (#56).
  // Specs grouped under the endpoint are listed in that menu, so it stays when there are any.
  // An Admin keeps the menu too: New agent is in it (#250). So does a caller with an agent of
  // their own: it is listed under "Your agents" (console #268).
  const hasGroupedSpecs = (modelSpecs ?? []).some((spec) => spec.group === endpoint.value);
  // From the whole list, not only the named rows: before the first names answer an owner still gets the menu.
  const ownsAgent =
    endpoint.ownsAgent === true ||
    (endpoint.models ?? []).some((model) => isOwnAgentModel(model.name));
  const onlyModel =
    hasGroupedSpecs || isAdmin || ownsAgent ? undefined : mindStoneOnlyModel(endpoint);
  // That row is the agent's: its name, as on the selected-model button, and its description.
  const onlyName = onlyModel ? (endpoint.modelNames?.[onlyModel] ?? endpoint.label) : undefined;
  /** Plain text, shown as text: never parsed as markup. */
  const onlyDescription = onlyModel ? endpoint.modelDescriptions?.[onlyModel] : undefined;

  const renderIconLabel = () => (
    <div className="flex min-w-0 items-center gap-2">
      {endpoint.icon && (
        <div className="flex shrink-0 items-center justify-center" aria-hidden="true">
          {endpoint.icon}
        </div>
      )}
      {onlyModel ? (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="truncate text-left">{onlyName}</span>
          {/* Cut to one line by CSS only: the whole text stays in the row for a screen reader. */}
          {onlyDescription && (
            <span
              className="truncate text-left text-xs font-normal"
              data-testid="model-description"
            >
              {onlyDescription}
            </span>
          )}
        </div>
      ) : (
        <span className="truncate text-left">{endpoint.label}</span>
      )}
    </div>
  );
  const isEndpointSelected =
    !selectedSpec &&
    selectedEndpoint === endpoint.value &&
    (!onlyModel || selectedValues.model === onlyModel);

  if (!shouldRenderEndpointOption(endpoint)) {
    return null;
  }

  if (endpoint.hasModels && !onlyModel) {
    const placeholder =
      isAgentsEndpoint(endpoint.value) || isAssistantsEndpoint(endpoint.value)
        ? localize('com_endpoint_search_var', { 0: endpoint.label })
        : localize('com_endpoint_search_endpoint_models', { 0: endpoint.label });
    return (
      <Menu
        id={`endpoint-${endpoint.value}-menu`}
        key={`endpoint-${endpoint.value}-item`}
        searchValue={searchValue}
        onSearch={(value) => setEndpointSearchValue(endpoint.value, value)}
        combobox={<input placeholder=" " />}
        comboboxLabel={placeholder}
        onClick={() => handleSelectEndpoint(endpoint)}
        label={
          <div className="group flex w-full min-w-0 items-center justify-between gap-1.5 py-1 text-sm">
            {renderIconLabel()}
            <div className="flex shrink-0 items-center gap-1">
              {isUserProvided && (
                <SettingsButton endpoint={endpoint} handleOpenKeyDialog={handleOpenKeyDialog} />
              )}
              {isEndpointSelected && (
                <>
                  <CheckCircle2 className="size-4 shrink-0 text-text-primary" aria-hidden="true" />
                  <VisuallyHidden>{localize('com_a11y_selected')}</VisuallyHidden>
                </>
              )}
            </div>
          </div>
        }
      >
        <EndpointMenuContent endpoint={endpoint} endpointIndex={endpointIndex} isAdmin={isAdmin} />
      </Menu>
    );
  } else {
    return (
      <MenuItem
        ref={itemRef}
        id={`endpoint-${endpoint.value}-menu`}
        key={`endpoint-${endpoint.value}-item`}
        onClick={() =>
          onlyModel ? handleSelectModel(endpoint, onlyModel) : handleSelectEndpoint(endpoint)
        }
        aria-selected={isEndpointSelected || undefined}
        className="group flex w-full cursor-pointer items-center justify-between gap-1.5 py-2 text-sm"
      >
        {renderIconLabel()}
        <div className="flex shrink-0 items-center gap-2">
          {endpointRequiresUserKey(endpoint.value) && (
            <SettingsButton endpoint={endpoint} handleOpenKeyDialog={handleOpenKeyDialog} />
          )}
          {onlyModel && (
            <OnlyModelPin endpoint={endpoint} modelId={onlyModel} isActive={isActive} />
          )}
          {isAssistantsNotLoaded && (
            <TooltipAnchor
              description={localize('com_ui_click_to_view_var', { 0: endpoint.label })}
              side="top"
              render={
                <span className="flex items-center">
                  <MousePointerClick className="size-4 text-text-secondary" aria-hidden="true" />
                </span>
              }
            />
          )}
          {isEndpointSelected && !isAssistantsNotLoaded && (
            <>
              <CheckCircle2 className="size-4 shrink-0 text-text-primary" aria-hidden="true" />
              <VisuallyHidden>{localize('com_a11y_selected')}</VisuallyHidden>
            </>
          )}
        </div>
      </MenuItem>
    );
  }
}

export function renderEndpoints(mappedEndpoints: Endpoint[]) {
  return mappedEndpoints.map((endpoint, index) => (
    <EndpointItem
      endpoint={endpoint}
      endpointIndex={index}
      key={`endpoint-${endpoint.value}-${index}`}
    />
  ));
}
