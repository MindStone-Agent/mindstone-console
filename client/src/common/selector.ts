import React from 'react';
import { TStartupConfig } from 'librechat-data-provider';

export interface Endpoint {
  value: string;
  label: string;
  hasModels: boolean;
  models?: Array<{ name: string; isGlobal?: boolean }>;
  icon: React.ReactNode;
  agentNames?: Record<string, string>;
  assistantNames?: Record<string, string>;
  /** Display names for model ids, such as MindStone's agents (mindstone/<agentId>, #53). */
  modelNames?: Record<string, string>;
  /** One line of plain text shown under a model's name in the menu, such as a MindStone agent's description. */
  modelDescriptions?: Record<string, string>;
  /** MindStone: the caller owns a User agent, whether or not its name is known yet (console #268). */
  ownsAgent?: boolean;
  modelIcons?: Record<string, string | undefined>;
  searchAliases?: string[];
}

export interface SelectedValues {
  endpoint: string | null;
  model: string | null;
  modelSpec: string | null;
}

export interface ModelSelectorProps {
  startupConfig: TStartupConfig | undefined;
}
