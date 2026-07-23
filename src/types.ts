/**
 * Type definitions for NDB MCP Server
 */

// Configuration interfaces
export interface NDBConfig {
  baseUrl: string;
  username?: string;
  password?: string;
  token?: string;
  timeout?: number;
  verifySsl?: boolean;
  customInstructions?: string[];
}

// Tool call argument types
export interface ToolCallArgs {
  [key: string]: any;
}

// Tag interface
export interface Tag {
  tagId: string;
  value: string;
}

// Engine-specific parameter validation interfaces
export interface EngineParameter {
  value: string | undefined;
  description: string;
  type: string;
  defaultValue: string | undefined;
  regex: string | undefined;
}

export interface ParameterClassification {
  required: Record<string, EngineParameter>;
  optional: Record<string, EngineParameter>;
  engineSpecific: string[];
}

export interface ValidationResponse {
  status: 'user_validation_required';
  message: string;
  parameters: {
    core: Record<string, any>;
    infrastructure: Record<string, any>;
    timeMachine?: any;
    clustering?: {
      nodeCount: number;
      nodes: any[];
    };
    engineSpecific: {
      required: Record<string, EngineParameter>;
      optional: Record<string, EngineParameter>;
    };
  };
  validation: {
    requiredParamsPresent: boolean;
    optionalParamsConfigured: number;
    totalOptionalParams: number;
  };
}
