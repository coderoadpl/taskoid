import { z } from 'zod';
import { changeSeqSchema } from './changes.js';
import { commentWireSchema } from './comment.js';
import { epicWireSchema } from './epic.js';
import { labelWireSchema } from './label.js';
import { projectWireSchema } from './project.js';
import { sectionWireSchema } from './section.js';
import { statusWireSchema } from './status.js';
import { taskRelationWireSchema } from './task-relation.js';
import { taskWireSchema } from './task.js';
import { workspaceWireSchema } from './workspace.js';

export const syncSnapshotSchema = z.object({
  seq: changeSeqSchema.meta({ description: 'The workspace head from the same database image as the snapshot. Resume GET /api/v1/changes after this sequence.' }),
  snapshot: z.object({
    workspace: workspaceWireSchema.nullable(),
    projects: z.array(projectWireSchema),
    statuses: z.array(statusWireSchema),
    sections: z.array(sectionWireSchema),
    labels: z.array(labelWireSchema),
    tasks: z.array(taskWireSchema),
    epics: z.array(epicWireSchema),
    comments: z.array(commentWireSchema),
    taskRelations: z.array(taskRelationWireSchema),
  }).meta({ description: 'Replacement state for the caller’s readable workspace. Deleted records are absent; archived records remain.' }),
});
export type SyncSnapshot = z.infer<typeof syncSnapshotSchema>;
