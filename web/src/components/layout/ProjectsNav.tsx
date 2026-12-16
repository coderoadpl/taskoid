import type { ReactNode } from 'react';
import { IconButton } from '@mui/material';
import { styled } from '@mui/material/styles';
import { ChevronDown, ChevronRight, Pencil, Plus } from 'lucide-react';

import { useI18n } from '../../i18n/locale.js';
import { projectTree, type ProjectBranch } from '../../lib/project-tree.js';
import { tk } from '../../theme/taskoid-theme.js';
import { hueOf } from '../../theme/taskoid-tokens.js';

const Group = styled('section')(({ theme }) => ({
  marginTop: 12, paddingTop: 8, borderTop: `1px solid ${tk(theme).divider}`,
}));

const HeadingRow = styled('div')({ display: 'flex', alignItems: 'center', gap: 2 });

const Heading = styled('button')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  flex: 1,
  minWidth: 0,
  minHeight: 32,
  padding: '0 8px',
  ...theme.typography.caption,
  fontWeight: 600,
  fontSize: '11px',
  letterSpacing: '0.11em',
  textTransform: 'uppercase',
  color: tk(theme).text.secondary,
  background: 'none',
  border: 0,
  borderRadius: 6,
  cursor: 'pointer',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
}));

const List = styled('ul')({
  listStyle: 'none', margin: 0, padding: 0,
  '& > li > div > a': { fontWeight: 600 },
  '& ul a': { fontSize: '13px' },
});
const Line = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 28px 28px',
  alignItems: 'center',
  gap: 2,
  '@media (hover: hover)': {
    '& .project-edit': { opacity: 0 },
    '&:hover .project-edit, &:focus-within .project-edit': { opacity: 1 },
  },
});
const Row = styled('li')({ '& ul': { paddingLeft: 20 } });
const Notice = styled('p')(({ theme }) => ({
  margin: '4px 8px', ...theme.typography.caption, color: tk(theme).text.secondary,
}));
const Dot = styled('span', { shouldForwardProp: (prop) => prop !== 'colorToken' })<{ colorToken: string }>(
  ({ theme, colorToken }) => ({
    width: 18,
    height: 18,
    display: 'grid',
    placeItems: 'center',
    color: tk(theme).hue[hueOf(colorToken)],
    '&::before': {
      content: '""', width: 8, height: 8, borderRadius: '50%', backgroundColor: 'currentColor',
      boxShadow: `0 0 0 2px color-mix(in srgb, currentColor ${tk(theme).tint}, transparent)`,
    },
  }),
);

type ProjectLink = (project: ProjectBranch, dot: ReactNode) => ReactNode;

interface TreeProps {
  onEditProject: ((project: ProjectBranch) => void) | undefined;
  byParent: ReturnType<typeof projectTree>;
  parentId: string | null;
  depth: number;
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  renderLink: ProjectLink;
}

const Branches = ({ byParent, parentId, depth, collapsed, toggle, renderLink, onEditProject }: TreeProps) => {
  const { f } = useI18n();
  return (
    <List>
      {byParent.get(parentId)?.map((project) => {
        const expandable = depth < 3 && byParent.has(project.id);
        const expanded = expandable && !collapsed.has(project.id);
        const Chevron = expanded ? ChevronDown : ChevronRight;
        return (
          <Row key={project.id}>
            <Line>
              {renderLink(project, <Dot colorToken={project.color} aria-hidden />)}
              {onEditProject === undefined ? null : (
                <IconButton className="project-edit" size="small" aria-label={f.editProjectNamed(project.name)} onClick={() => onEditProject(project)} sx={{ gridColumn: 2 }}>
                  <Pencil size={13} aria-hidden />
                </IconButton>
              )}
              {expandable ? (
                <IconButton
                  size="small"
                  sx={{ gridColumn: 3 }}
                  aria-label={expanded ? f.collapse(project.name) : f.expand(project.name)}
                  aria-expanded={expanded}
                  onClick={() => toggle(project.id)}
                >
                  <Chevron size={14} aria-hidden />
                </IconButton>
              ) : null}
            </Line>
            {expanded ? (
              <Branches byParent={byParent} parentId={project.id} depth={depth + 1} collapsed={collapsed} toggle={toggle} renderLink={renderLink} onEditProject={onEditProject} />
            ) : null}
          </Row>
        );
      })}
    </List>
  );
};

export const ProjectsNav = ({ projects, collapsed, toggle, renderLink, notice, onAddProject, onEditProject }: {
  projects: readonly ProjectBranch[];
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  renderLink: ProjectLink;
  notice?: string | undefined;
  onAddProject?: (() => void) | undefined;
  onEditProject?: ((project: ProjectBranch) => void) | undefined;
}) => {
  const { t } = useI18n();
  const expanded = !collapsed.has('projects');
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <Group>
      <HeadingRow>
        <Heading type="button" aria-expanded={expanded} onClick={() => toggle('projects')}>
          {t('projects')}
          <Chevron size={16} strokeWidth={1.6} aria-hidden />
        </Heading>
        {onAddProject === undefined ? null : (
          <IconButton size="small" aria-label={t('addProject')} onClick={onAddProject}>
            <Plus size={16} strokeWidth={1.8} aria-hidden />
          </IconButton>
        )}
      </HeadingRow>
      {expanded ? (
        notice === undefined ? (
          <Branches byParent={projectTree(projects)} parentId={null} depth={1} collapsed={collapsed} toggle={toggle} renderLink={renderLink} onEditProject={onEditProject} />
        ) : <Notice>{notice}</Notice>
      ) : null}
    </Group>
  );
};
