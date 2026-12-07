export const PROJECT_SCOPE_BY_ROUTE = {
  projects: 'projects:read', projectGet: 'projects:read', projectCreate: 'projects:create', projectUpdate: 'projects:update',
  projectArchive: 'projects:archive', projectUnarchive: 'projects:archive', projectDelete: null, projectRestore: null,
  statuses: 'projects:read', statusGet: 'projects:read', statusCreate: 'projects:update', statusUpdate: 'projects:update', statusDelete: 'projects:update',
  sections: 'projects:read', sectionGet: 'projects:read', sectionCreate: 'projects:update', sectionUpdate: 'projects:update', sectionDelete: 'projects:update', sectionArchive: 'projects:update',
} as const;

export const WORKLOG_SCOPE_BY_ROUTE = {
  workLogs: 'worklogs:read', workLogGet: 'worklogs:read', workLogUpsert: 'worklogs:write', workLogUpdate: 'worklogs:write',
  workLogLinkTask: 'worklogs:write', workLogEvent: 'worklogs:write', workLogRoute: 'worklogs:write',
} as const;
