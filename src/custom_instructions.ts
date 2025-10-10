/**
 * Custom Instructions Handler for NDB MCP Server
 * 
 * Handles custom instructions that modify the behavior of the agent
 * when interacting with users through MCP protocol.
 */

export interface CustomInstructionsConfig {
  instructions: string[];
}

/**
 * Load custom instructions from environment variables
 */
export function loadCustomInstructions(): CustomInstructionsConfig {
  const customInstructions = process.env.NDB_CUSTOM_INSTRUCTIONS;
  const instructions = customInstructions 
    ? customInstructions.split('|').map(s => s.trim()).filter(s => s.length > 0)
    : [];

  return {
    instructions
  };
}

/**
 * Generate system prompt with custom instructions
 */
export function generateSystemPrompt(config: CustomInstructionsConfig): string {
  const basePrompt = 'You are an NDB (Nutanix Database Service) assistant that helps manage databases and infrastructure.';
  
  if (config.instructions.length === 0) {
    return basePrompt;
  }
  
  const customInstructionsText = config.instructions
    .map((instruction, index) => `${index + 1}. ${instruction}`)
    .join('\n');
  
  return `${basePrompt}

Additional Instructions:
${customInstructionsText}`;
}
