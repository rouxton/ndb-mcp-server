/**
 * Utility functions for NDB MCP Server
 */

 /**
 * Format individual values appropriately
 */
function formatValue(value: any): string {
  if (value === null || value === undefined) {
    return 'N/A';
  }
  
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }
  
  if (typeof value === 'string') {
    // Format timestamps
    if (value.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)) {
      try {
        return new Date(value).toLocaleString();
      } catch {
        return value;
      }
    }
    return value;
  }
  
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }
    // If array contains only primitives, join as before
    if (value.every(item => (typeof item !== 'object' || item === null))) {
      if (value.length <= 3) {
        return `[${value.join(', ')}]`;
      }
      return `[${value.length} items: ${value.slice(0, 2).join(', ')}...]`;
    }
    // If array contains objects, pretty print each item
    return '[\n' + value.map((item, idx) => {
      if (typeof item === 'object' && item !== null) {
        // Indent nested objects for readability
        const formatted = JSON.stringify(item, null, 2).replace(/^/gm, '  ');
        return `  [${idx}]:\n${formatted}`;
      }
      return `  [${idx}]: ${String(item)}`;
    }).join(',\n') + '\n]';
  }
  
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) {
      return '{}';
    }
    if (keys.length <= 3) {
      return `{${keys.join(', ')}}`;
    }
    return `{${keys.length} properties}`;
  }
  
  return String(value);
}

/**
 * Parse JSON argument from tool call
 */
export function parseJsonArgument(arg: any): any {
  if (typeof arg === 'string') {
    try {
      return JSON.parse(arg);
    } catch {
      return arg;
    }
  }
  return arg;
}

/**
 * Validate UUID format
 */
export function isValidUUID(uuid: string): boolean {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return uuidRegex.test(uuid);
}

/**
 * Sanitize string for logging (remove sensitive data)
 */
export function sanitizeForLogging(str: string): string {
  // Remove potential passwords, tokens, etc.
  return str
    .replace(/password['":\s]*['"](.*?)['"]/, 'password":"***"')
    .replace(/token['":\s]*['"](.*?)['"]/, 'token":"***"')
    .replace(/secret['":\s]*['"](.*?)['"]/, 'secret":"***"')
    .replace(/key['":\s]*['"](.*?)['"]/, 'key":"***"');
}

/**
 * Convert bytes to human readable format
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

/**
 * Convert duration to human readable format
 */
export function formatDuration(startTime: string, endTime?: string): string {
  const start = new Date(startTime);
  const end = endTime ? new Date(endTime) : new Date();
  const durationMs = end.getTime() - start.getTime();
  
  if (durationMs < 1000) {
    return `${durationMs}ms`;
  }
  
  const seconds = Math.floor(durationMs / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ${seconds % 60}s`;
  }
  
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ${minutes % 60}m`;
  }
  
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

/**
 * Extract error message from various error types
 */
export function extractErrorMessage(error: any): string {
  if (typeof error === 'string') {
    return error;
  }
  
  if (error?.message) {
    return error.message;
  }
  
  if (error?.response?.data?.message) {
    return error.response.data.message;
  }
  
  if (error?.response?.statusText) {
    return `HTTP ${error.response.status}: ${error.response.statusText}`;
  }
  
  return 'Unknown error occurred';
}

/**
 * Advanced filtering utility for arrays of objects, supporting nested properties (e.g. versions.name, databases.length)
 * Used by list_dbservers, list_profiles, and can be reused elsewhere.
 *
 * @param {Array} arr - Array of objects to filter
 * @param {string} valueType - Comma-separated list of fields (e.g. "name,versions.length,versions.published")
 * @param {string} value - Comma-separated list of values (e.g. "*prod*,>=2,true")
 * @returns {Array} Filtered array
 */
function matchNested(item: any, path: string[], value: string): boolean {
  if (path.length === 0) return false;
  const key = path[0];
  const rest = path.slice(1);
  if (Array.isArray(item)) {
    // If current item is array, match any element recursively
    return item.some((el) => matchNested(el, path, value));
  }
  // Special handling for properties.<propertyName> and tags.<tagName>
  if ((key === 'properties' || key === 'tags') && rest.length > 0) {
    const nameKey = key === 'properties' ? 'name' : 'tagName';
    const nameToFind = rest[0];
    const valuePath = rest.slice(1);
    if (!Array.isArray(item[key])) return false;
    return item[key].some((obj: any) => {
      if (!obj[nameKey] || obj[nameKey].toLowerCase() !== nameToFind.toLowerCase()) return false;
      if (valuePath.length === 0) {
        // Compare value property
        const objVal = obj.value;
        const orValues = value.split('|').map(v => v.trim());
        return orValues.some(orVal => {
          if (orVal.startsWith('!')) return String(objVal) !== orVal.substring(1);
          if (orVal.startsWith('>=')) return objVal >= orVal.substring(2);
          if (orVal.startsWith('<=')) return objVal <= orVal.substring(2);
          if (orVal.startsWith('>')) return objVal > orVal.substring(1);
          if (orVal.startsWith('<')) return objVal < orVal.substring(1);
          if (orVal.startsWith('*') && orVal.endsWith('*')) {
            const search = orVal.slice(1, -1).toLowerCase();
            return String(objVal).toLowerCase().includes(search);
          }
          return String(objVal) === orVal;
        });
      } else {
        // Continue recursion for deeper property
        return matchNested(obj, valuePath, value);
      }
    });
  }
  // Array length filtering: e.g. versions.length, databases.length
  if ((rest.length === 1 && rest[0] === 'length' && Array.isArray(item[key])) || (rest.length === 0 && Array.isArray(item[key]))) {
    const count = item[key].length;
    const orValues = value.split('|').map(v => v.trim());
    return orValues.some(orVal => {
      if (orVal.startsWith('>=')) return count >= Number(orVal.substring(2));
      if (orVal.startsWith('<=')) return count <= Number(orVal.substring(2));
      if (orVal.startsWith('>')) return count > Number(orVal.substring(1));
      if (orVal.startsWith('<')) return count < Number(orVal.substring(1));
      if (orVal.startsWith('=')) return count === Number(orVal.substring(1));
      return count === Number(orVal);
    });
  }
  if (rest.length === 0) {
    // Last segment: match value
    const itemVal = item?.[key];
    // OR operator support
    const orValues = value.split('|').map(v => v.trim());
    return orValues.some(orVal => {
      if (orVal.startsWith('!')) return String(itemVal) !== orVal.substring(1);
      if (orVal.startsWith('>=')) return itemVal >= orVal.substring(2);
      if (orVal.startsWith('<=')) return itemVal <= orVal.substring(2);
      if (orVal.startsWith('>')) return itemVal > orVal.substring(1);
      if (orVal.startsWith('<')) return itemVal < orVal.substring(1);
      if (orVal.startsWith('*') && orVal.endsWith('*')) {
        const search = orVal.slice(1, -1).toLowerCase();
        return String(itemVal).toLowerCase().includes(search);
      }
      return String(itemVal) === orVal;
    });
  } else {
    // Not last segment: recurse
    return matchNested(item?.[key], rest, value);
  }
}

export function advancedFilter(arr: any[], valueType?: string, value?: string): any[] {
  if (!Array.isArray(arr) || !valueType || !value) return arr;
  const keys = valueType.split(',').map((k: string) => k.trim());
  const values = value.split(',').map((v: string) => v.trim());
  return arr
    .map((item: any) => {
      let keep = true;
      let newItem = { ...item };
      keys.forEach((key: string, idx: number) => {
        const val = values[idx];
        // Multi-level nested filtering: dot notation
        if (key.includes('.')) {
          const path = key.split('.');
          // If the first segment is an array property, prune it
          if (Array.isArray(item[path[0]])) {
            const filteredArr = item[path[0]].filter((el: any) => matchNested(el, path.slice(1), val));
            newItem[path[0]] = filteredArr;
            if (filteredArr.length === 0) keep = false;
          } else {
            // If not an array, just match as before
            if (!matchNested(item, path, val)) keep = false;
          }
        } else {
          // OR operator support: split by '|', match if any value matches
          const orValues = val.split('|').map(v => v.trim());
          if (Array.isArray(item[key])) {
            const count = item[key].length;
            if (!orValues.some(orVal => {
              if (orVal.startsWith('>=')) return count >= Number(orVal.substring(2));
              if (orVal.startsWith('<=')) return count <= Number(orVal.substring(2));
              if (orVal.startsWith('>')) return count > Number(orVal.substring(1));
              if (orVal.startsWith('<')) return count < Number(orVal.substring(1));
              if (orVal.startsWith('=')) return count === Number(orVal.substring(1));
              return count === Number(orVal);
            })) keep = false;
          } else {
            const itemVal = item[key];
            if (!orValues.some(orVal => {
              if (orVal.startsWith('!')) return String(itemVal) !== orVal.substring(1);
              if (orVal.startsWith('>=')) return itemVal >= orVal.substring(2);
              if (orVal.startsWith('<=')) return itemVal <= orVal.substring(2);
              if (orVal.startsWith('>')) return itemVal > orVal.substring(1);
              if (orVal.startsWith('<')) return itemVal < orVal.substring(1);
              if (orVal.startsWith('*') && orVal.endsWith('*')) {
                const search = orVal.slice(1, -1).toLowerCase();
                return String(itemVal).toLowerCase().includes(search);
              }
              return String(itemVal) === orVal;
            })) keep = false;
          }
        }
      });
      return keep ? newItem : null;
    })
    .filter(Boolean);
}