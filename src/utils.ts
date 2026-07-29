/**
 * Utility functions for NDB MCP Server
 */

/**
 * Map a raw NDB tags array to the reduced shape returned by list_* tools.
 * Used by list_databases, list_dbservers, list_clones, list_time_machines, and list_snapshots.
 *
 * entityId/entityType are omitted: they always match the parent entity that
 * contains this tags array, so they're redundant in a list_* response.
 * tagId is kept because it's the reference needed to reassign this tag via
 * update_database/update_dbserver/etc. ({tagId, value}), or to call update_tag/delete_tag.
 */
export function mapTags(tags: any): any[] {
  return Array.isArray(tags)
    ? tags.map((t: any) => ({
        tagId: t.tagId,
        tagName: t.tagName,
        value: t.value
      }))
    : [];
}

/**
 * Apply optional client-side pagination to an already-filtered array.
 * Returns the input array unchanged when limit is not provided, so existing
 * callers that never pass limit/offset keep getting the full result set.
 * Used by list_databases, list_dbservers, list_clones, and list_time_machines,
 * whose underlying NDB endpoints don't support server-side pagination.
 */
export function paginate<T>(arr: T[], limit?: number, offset?: number): T[] {
  if (limit === undefined || limit === null) return arr;
  const start = offset && offset > 0 ? offset : 0;
  return arr.slice(start, start + limit);
}

/**
 * Map a raw NDB properties array to its reduced {name, value} shape.
 * Used by list_dbservers and list_profiles (profile version properties).
 */
export function mapNameValueProperties(properties: any): any[] {
  return Array.isArray(properties)
    ? properties.map((p: any) => ({
        name: p.name,
        value: p.value
      }))
    : [];
}

/**
 * NDB's /operations/short-info API takes `status` as one of these numeric codes,
 * not the human-readable name — passing a name straight through (e.g. "FAILED")
 * causes the API to fail with a 500 ERA-SQL-0000001 repository error instead of
 * a validation error. Used by list_operations to accept readable names too.
 */
const OPERATION_STATUS_CODES: Record<string, string> = {
  NONE: '0',
  RUNNING: '1',
  STOPPED: '2',
  SUSPENDED: '3',
  FAILED: '4',
  SUCCESS: '5',
  PAUSED: '6',
  RESUMED: '7',
  UNASSIGNED: '8',
  EXPIRED: '9',
  NOT_YET_STARTED: '10',
  SKIPPED: '11',
  NOT_INITIALIZED: '12',
  SCHEDULED: '13',
  EA_HELD: '14',
  DEPRECATED: '15',
  EA_SWITCHING: '16',
  COMPLETED_WITH_WARNING: '17'
};

/**
 * Map a human-readable operation status (case/spacing-insensitive, e.g. "Failed",
 * "not yet started") to the numeric code NDB's API expects. Falls through
 * unchanged when the input isn't a recognized name, so an already-numeric code
 * (or any other value) is passed to the API as-is.
 */
export function mapOperationStatus(status: string): string {
  const normalized = status.trim().toUpperCase().replace(/[\s-]+/g, '_');
  return OPERATION_STATUS_CODES[normalized] ?? status;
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
interface NestedObject {
  [key: string]: any;
  name?: string;
  value?: any;
  properties?: NestedObject[];
  tags?: { tagName: string; value: any }[];
}

function parseValue(value: string): string[][] {
  return value.split('&').map(g => g.trim().split('|').map(v => v.trim()));
}

// Matches YYYY-MM-DD, optionally followed by a time component (space or T separator).
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/;
// Matches dotted numeric versions with an optional trailing non-numeric suffix, e.g. "15.6", "12c", "2019".
const VERSION_PATTERN = /^\d+(\.\d+)*[a-zA-Z]*$/;

/**
 * Resolve two raw values (item value and filter operand) to a comparable pair for
 * ordering operators (>, <, >=, <=). Tries, in order: date, dotted version, plain
 * number, then falls back to string comparison. Both sides must resolve to the same
 * kind for that kind to be used, otherwise falls back to string comparison.
 */
function compareOrdinal(itemVal: any, operand: string): number {
  const itemStr = String(itemVal);

  if (DATE_PATTERN.test(itemStr) && DATE_PATTERN.test(operand)) {
    const a = Date.parse(itemStr.replace(' ', 'T'));
    const b = Date.parse(operand.replace(' ', 'T'));
    if (!isNaN(a) && !isNaN(b)) return a - b;
  }

  if (VERSION_PATTERN.test(itemStr) && VERSION_PATTERN.test(operand)) {
    const aParts = itemStr.match(/^\d+(\.\d+)*/)![0].split('.').map(Number);
    const bParts = operand.match(/^\d+(\.\d+)*/)![0].split('.').map(Number);
    const len = Math.max(aParts.length, bParts.length);
    for (let i = 0; i < len; i++) {
      const diff = (aParts[i] ?? 0) - (bParts[i] ?? 0);
      if (diff !== 0) return diff;
    }
    // Numeric parts are equal: break the tie on any trailing suffix (e.g. "12c" vs "12d").
    const aSuffix = itemStr.replace(/^[\d.]+/, '');
    const bSuffix = operand.replace(/^[\d.]+/, '');
    if (aSuffix !== bSuffix) return aSuffix < bSuffix ? -1 : 1;
    return 0;
  }

  const aNum = Number(itemStr);
  const bNum = Number(operand);
  if (itemStr !== '' && operand !== '' && !isNaN(aNum) && !isNaN(bNum)) {
    return aNum - bNum;
  }

  return itemStr < operand ? -1 : itemStr > operand ? 1 : 0;
}

function compareValue(itemVal: any, orVal: string): boolean {
  if (orVal.startsWith('!')) {
    return String(itemVal) !== orVal.substring(1);
  }
  if (orVal.startsWith('=')) {
    return String(itemVal) === orVal.substring(1);
  }
  if (orVal.startsWith('>=')) {
    return compareOrdinal(itemVal, orVal.substring(2)) >= 0;
  }
  if (orVal.startsWith('<=')) {
    return compareOrdinal(itemVal, orVal.substring(2)) <= 0;
  }
  if (orVal.startsWith('>')) {
    return compareOrdinal(itemVal, orVal.substring(1)) > 0;
  }
  if (orVal.startsWith('<')) {
    return compareOrdinal(itemVal, orVal.substring(1)) < 0;
  }
  // Handle wildcard patterns: *value (ends with), value* (starts with), *value* (contains)
  if (orVal.includes('*')) {
    const itemStr = String(itemVal).toLowerCase();
    if (orVal.startsWith('*') && orVal.endsWith('*')) {
      // *value* - contains
      const search = orVal.slice(1, -1).toLowerCase();
      return itemStr.includes(search);
    } else if (orVal.startsWith('*')) {
      // *value - ends with
      const search = orVal.slice(1).toLowerCase();
      return itemStr.endsWith(search);
    } else if (orVal.endsWith('*')) {
      // value* - starts with
      const search = orVal.slice(0, -1).toLowerCase();
      return itemStr.startsWith(search);
    }
  }
  return String(itemVal) === orVal;
}

function matchNested(item: any, path: string[], value: string): boolean {
  if (path.length === 0) return false;
  const key = path[0];
  const rest = path.slice(1);
  const andGroups = parseValue(value);

  // Check if item is an array FIRST, before checking if key exists
  if (Array.isArray(item)) {
    return item.some((el: any) => matchNested(el, path, value));
  }

  // Si la clé n'existe pas, on retourne false (item ne peut pas correspondre au filtre)
  if (item[key] === undefined) return false;

  if ((key === 'properties' || key === 'tags') && rest.length > 0) {
    const nameKey = key === 'properties' ? 'name' : 'tagName';
    const nameToFind = rest[0];
    const valuePath = rest.slice(1);
    if (!Array.isArray(item[key])) return false; 
    const found = item[key].find((obj: any) => obj[nameKey]?.toLowerCase() === nameToFind.toLowerCase());
    if (!found) return false;
    if (valuePath.length === 0) {
      const objVal = found.value;
      return andGroups.every(andGroup => andGroup.some(orVal => compareValue(objVal, orVal)));
    } else {
      return matchNested(found, valuePath, value);
    }
  }

  if ((rest.length === 1 && rest[0] === 'length' && Array.isArray(item[key])) || (rest.length === 0 && Array.isArray(item[key]))) {
    const count = item[key].length;
    return andGroups.every(andGroup => andGroup.some(orVal => compareValue(count, orVal)));
  }

  if (rest.length === 0) {
    const itemVal = item?.[key];
    return andGroups.every(andGroup => andGroup.some(orVal => compareValue(itemVal, orVal)));
  } else {
    return matchNested(item?.[key], rest, value);
  }
}

export function advancedFilter(arr: any[], valueType?: string, value?: string): any[] {
  if (!Array.isArray(arr) || !valueType || !value) return arr;
  const keys = valueType.split(',').map((k: string) => k.trim());
  const values = value.split(',').map((v: string) => v.trim());

  return arr.filter((item: any) => {
    let keep = true;
    keys.forEach((key: string, idx: number) => {
      const val = values[idx];
      if (key.includes('.')) {
        const path = key.split('.');
        if (!matchNested(item, path, val)) keep = false;
      } else {
        const andGroups = parseValue(val);
        if (item[key] === undefined) return; // Si la clé n'existe pas, on ne filtre pas
        if (Array.isArray(item[key])) {
          const count = item[key].length;
          if (!andGroups.every(andGroup => andGroup.some(orVal => compareValue(count, orVal)))) keep = false;
        } else {
          const itemVal = item[key];
          if (!andGroups.every(andGroup => andGroup.some(orVal => compareValue(itemVal, orVal)))) keep = false;
        }
      }
    });
    return keep;
  });
}


/**
 * Validate and collect missing parameters using Zod schema
 *
 * @param args - The arguments to validate
 * @param inputFile - The input file containing engine-specific properties
 * @param schema - The Zod schema to validate against
 * @returns An array of missing parameters
 */
export async function validateAndCollectMissingParams(args: any, inputFile: any, schema: any) {
  const missing = [];
  // Use the provided schema to check required fields
  const result = schema.safeParse(args);
  if (!result.success) {
    for (const err of result.error.errors) {
      missing.push({
        parameter: err.path.join('.'),
        description: err.message,
        type: 'required'
      });
    }
  }
  // Custom cross-field validation: nodeCount === nodes.length
  if (
    typeof args.nodeCount === 'number' &&
    Array.isArray(args.nodes)
  ) {
    if (args.nodeCount !== args.nodes.length) {
      missing.push({
        parameter: 'nodeCount',
        description: `nodeCount (${args.nodeCount}) does not match number of nodes (${args.nodes.length})`,
        type: 'cross_field'
      });
    }
  }
  // Check specific engine properties from inputFile
  if (inputFile?.properties) {
    for (const prop of inputFile.properties) {
      if (prop.required === 'Y') {
        const hasValue = args.actionArguments?.some((arg: any) => arg.name === prop.name);
        if (!hasValue) {
          missing.push({
            parameter: prop.name,
            description: prop.description || prop.display_name,
            type: 'engine_specific',
            engineProperty: true,
            defaultValue: prop.default_value,
            regex: prop.regex
          });
        }
      }
    }
  }
  return missing;
}