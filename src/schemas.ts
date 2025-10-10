import { z } from 'zod';

const TagSchema = z.object({
  tagId: z.string(),
  value: z.string()
});

const SlaSchema = z.object({
  slaId: z.string(),
  nxClusterIds: z.array(z.string())
});

const SlaDetailsSchema = z.object({
  primarySla: SlaSchema
});

const SnapshotTimeOfDaySchema = z.object({
  hours: z.number(),
  minutes: z.number(),
  seconds: z.number()
});

const ContinuousScheduleSchema = z.object({
  enabled: z.boolean(),
  logBackupInterval: z.number().optional(),
  snapshotsPerDay: z.number().optional()
});

const WeeklyScheduleSchema = z.object({
  enabled: z.boolean(),
  dayOfWeek: z.string().optional()
});

const MonthlyScheduleSchema = z.object({
  enabled: z.boolean(),
  dayOfMonth: z.number().optional()
});

const QuarterlyScheduleSchema = z.object({
  enabled: z.boolean(),
  startMonth: z.string().optional(),
  dayOfMonth: z.number().optional()
});

const YearlyScheduleSchema = z.object({
  enabled: z.boolean(),
  month: z.string().optional(),
  dayOfMonth: z.number().optional()
});

const ScheduleSchema = z.object({
  snapshotTimeOfDay: SnapshotTimeOfDaySchema.optional(),
  continuousSchedule: ContinuousScheduleSchema.optional(),
  weeklySchedule: WeeklyScheduleSchema.optional(),
  monthlySchedule: MonthlyScheduleSchema.optional(),
  quarterlySchedule: QuarterlyScheduleSchema.optional(),
  yearlySchedule: YearlyScheduleSchema.optional()
});

const TimeMachineInfoSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  slaDetails: SlaDetailsSchema,
  schedule: ScheduleSchema,
  tags: z.array(TagSchema).optional(),
  autoTuneLogDrive: z.boolean()
});

const NodePropertySchema = z.object({
  name: z.enum(["node_type", "role", "failover_mode", "remote_archive_destination"]),
  value: z.union([
    z.enum(["haproxy", "database"]),
    z.string(),
    z.number(),
    z.boolean()
  ])
});

const NodeSchema = z.object({
  vmName: z.string(),
  computeProfileId: z.string().optional(),
  networkProfileId: z.string().optional(),
  newDbServerTimeZone: z.string().optional(),
  nxClusterId: z.string().optional(),
  properties: z.array(NodePropertySchema)
});

const SupportedEngines = [
  "postgres_database",
  "oracle_database",
  "sqlserver_database",
  "mariadb_database",
  "mysql_database",
  "saphana_database",
  "mongodb_database"
] as const;

export const ProvisionDatabaseRequestSchema = z.object({
  databaseType: z.enum(SupportedEngines).optional(),
  name: z.string().optional(),
  createDbserver: z.boolean().optional(),
  clustered: z.boolean().optional(),
  nodes: z.array(NodeSchema).optional(),
  // All other args are optional for base schema
  databaseDescription: z.string().optional(),
  softwareProfileId: z.string().optional(),
  softwareProfileVersionId: z.string().optional(),
  computeProfileId: z.string().optional(),
  networkProfileId: z.string().optional(),
  dbParameterProfileId: z.string().optional(),
  newDbServerTimeZone: z.string().optional(),
  timeMachineInfo: TimeMachineInfoSchema.optional(),
  actionArguments: z.array(z.object({
    name: z.string(),
    value: z.union([z.string(), z.number(), z.boolean()])
  })).optional(),
  nodeCount: z.number().optional(),
  nxClusterId: z.string().optional(),
  sshPublicKey: z.string().optional(),
  autoTuneStagingDrive: z.boolean().optional()
}).superRefine((data, ctx) => {
  // Enforce required fields (base and engine-specific)
  if (!data.databaseType) {
    ctx.addIssue({ path: ["databaseType"], message: "databaseType is required", code: z.ZodIssueCode.custom });
  }
  if (!data.name) {
    ctx.addIssue({ path: ["name"], message: "name is required", code: z.ZodIssueCode.custom });
  }
  if (typeof data.createDbserver !== "boolean") {
    ctx.addIssue({ path: ["createDbserver"], message: "createDbserver is required", code: z.ZodIssueCode.custom });
  }
  if (typeof data.clustered !== "boolean") {
    ctx.addIssue({ path: ["clustered"], message: "clustered is required", code: z.ZodIssueCode.custom });
  }
  if (!Array.isArray(data.nodes) || data.nodes.length === 0) {
    ctx.addIssue({ path: ["nodes"], message: "At least one node is required", code: z.ZodIssueCode.custom });
  }
  // Check for mandatory top-level fields
  if (!data.softwareProfileId) {
    ctx.addIssue({ path: ["softwareProfileId"], message: "softwareProfileId is required", code: z.ZodIssueCode.custom });
  }
  if (!data.softwareProfileVersionId) {
    ctx.addIssue({ path: ["softwareProfileVersionId"], message: "softwareProfileVersionId is required", code: z.ZodIssueCode.custom });
  }
  if (!data.computeProfileId && data.clustered) {
    ctx.addIssue({ path: ["computeProfileId"], message: "computeProfileId is required for clustered deployments", code: z.ZodIssueCode.custom });
  }
  if (!data.networkProfileId) {
    ctx.addIssue({ path: ["networkProfileId"], message: "networkProfileId is required", code: z.ZodIssueCode.custom });
  }
  if (!data.dbParameterProfileId) {
    ctx.addIssue({ path: ["dbParameterProfileId"], message: "dbParameterProfileId is required", code: z.ZodIssueCode.custom });
  }
  if (!data.nxClusterId) {
    ctx.addIssue({ path: ["nxClusterId"], message: "nxClusterId is required", code: z.ZodIssueCode.custom });
  }
  if (!data.nodeCount || (data.nodes?.length !== data.nodeCount)) {
    ctx.addIssue({ path: ["nodeCount"], message: "nodeCount is required or should be equal to the number of nodes", code: z.ZodIssueCode.custom });
  }

  // PostgreSQL-specific logic using deploy_haproxy from actionArguments
  if (data.databaseType === "postgres_database" && data.clustered) {
    const deployHaproxyArg = data.actionArguments?.find((arg: any) => arg.name === "deploy_haproxy");
    if (deployHaproxyArg?.value) {
      const haproxyNodes = data.nodes?.filter(node =>
        node.properties.some(p => p.name === "node_type" && p.value === "haproxy")
      ) || [];
      if (haproxyNodes.length !== 2) {
        ctx.addIssue({ path: ["nodes"], message: "Exactly two haproxy nodes are required when deploy_haproxy is true", code: z.ZodIssueCode.custom });
      }
    }
  }
    // Combined node validation loop
    data.nodes?.forEach((node, idx) => {
      const nodeType = node.properties.find(p => p.name === "node_type")?.value;
      // Generic validation for all nodes
      if (!node.vmName) ctx.addIssue({ path: ["nodes", idx, "vmName"], message: "vmName is required for all nodes", code: z.ZodIssueCode.custom });
      if (!node.nxClusterId) ctx.addIssue({ path: ["nodes", idx, "nxClusterId"], message: "nxClusterId is required for all nodes", code: z.ZodIssueCode.custom });
      // Enforce node_type for PostgreSQL
      if (data.databaseType === "postgres_database") {
        if (nodeType !== "database" && nodeType !== "haproxy") {
          ctx.addIssue({ path: ["nodes", idx, "properties"], message: "node_type must be either 'database' or 'haproxy' for PostgreSQL", code: z.ZodIssueCode.custom });
        }
      }
      // Database node validation
      if (nodeType === "database") {
        if (!node.networkProfileId) {
          ctx.addIssue({ path: ["nodes", idx, "networkProfileId"], message: "networkProfileId is required for database node", code: z.ZodIssueCode.custom });
        }
        if (data.clustered && !node.computeProfileId) {
          ctx.addIssue({ path: ["nodes", idx, "computeProfileId"], message: "computeProfileId is required for clustered database node", code: z.ZodIssueCode.custom });
        }
        // PostgreSQL-specific validation for database nodes
        if (data.databaseType === "postgres_database" && data.clustered) {
          if (!node.properties.find(p => p.name === "role")) {
            ctx.addIssue({ path: ["nodes", idx, "properties"], message: "role is required for database node", code: z.ZodIssueCode.custom });
          }
          if (!node.properties.find(p => p.name === "failover_mode")) {
            ctx.addIssue({ path: ["nodes", idx, "properties"], message: "failover_mode is required for database node", code: z.ZodIssueCode.custom });
          }
          if (!nodeType) {
            ctx.addIssue({ path: ["nodes", idx, "properties"], message: "node_type is required for database node", code: z.ZodIssueCode.custom });
          }
          // remote_archive_destination is optional
        }
      }
    });
});
