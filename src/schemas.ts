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

const NodeSchema = z.object({
  vmName: z.string(),
  computeProfileId: z.string().optional(),
  networkProfileId: z.string().optional(),
  newDbServerTimeZone: z.string().optional(),
  nxClusterId: z.string().optional(),
  properties: z.array(z.object({
    name: z.string(),
    value: z.union([z.string(), z.number(), z.boolean()])
  }))
});

export const ProvisionDatabaseRequestSchema = z.object({
  databaseType: z.string(),
  name: z.string(),
  databaseDescription: z.string().optional(),
  softwareProfileId: z.string(),
  softwareProfileVersionId: z.string(),
  computeProfileId: z.string(),
  networkProfileId: z.string(),
  dbParameterProfileId: z.string(),
  newDbServerTimeZone: z.string(),
  timeMachineInfo: TimeMachineInfoSchema,
  actionArguments: z.array(z.object({
    name: z.string(),
    value: z.union([z.string(), z.number(), z.boolean()])
  })),
  createDbserver: z.boolean(),
  nodeCount: z.number(),
  nxClusterId: z.string(),
  sshPublicKey: z.string(),
  clustered: z.boolean(),
  nodes: z.array(NodeSchema),
  autoTuneStagingDrive: z.boolean().optional()
}).superRefine((data, ctx) => {
  data.nodes.forEach((node, idx) => {
    const nodeType = node.properties.find(
      p => p.name === "node_type"
    )?.value;

    if (data.clustered) {
      if (nodeType === "database") {
        if (!node.computeProfileId) ctx.addIssue({ path: ["nodes", idx, "computeProfileId"], message: "Required for database node when clustered is true", code: z.ZodIssueCode.custom });
        if (!node.networkProfileId) ctx.addIssue({ path: ["nodes", idx, "networkProfileId"], message: "Required for database node when clustered is true", code: z.ZodIssueCode.custom });
        if (!node.nxClusterId) ctx.addIssue({ path: ["nodes", idx, "nxClusterId"], message: "Required for database node when clustered is true", code: z.ZodIssueCode.custom });
      } else {
        if (!node.nxClusterId) ctx.addIssue({ path: ["nodes", idx, "nxClusterId"], message: "Required for non-database clustered node", code: z.ZodIssueCode.custom });
      }
    } else {
      if (!node.vmName) ctx.addIssue({ path: ["nodes", idx, "vmName"], message: "vmName is required when clustered is false", code: z.ZodIssueCode.custom });
    }
  });
});
