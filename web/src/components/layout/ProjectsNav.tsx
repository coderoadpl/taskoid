import type { ReactNode } from 'react';
import { IconButton } from '@mui/material';
import { styled } from '@mui/material/styles';
import { ChevronDown, ChevronRight } from 'lucide-react';

import { useI18n } from '../../i18n/locale.js';
import { projectTree, type ProjectBranch } from '../../lib/project-tree.js';
import { tk } from '../../theme/taskoid-theme.js';
import { hueOf } from '../../theme/taskoid-tokens.js';

const Group = styled('section')({ marginTop: 16 });

const Heading = styled('button')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  width: '100%',
  minHeight: 32,
  padding: '0 8px',
  ...theme.typography.body1,
  fontWeight: 600,
  color: tk(theme).text.secondary,
  background: 'none',
  border: 0,
  borderRadius: 6,
  cursor: 'pointer',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
}));

const List = styled('ul')({ listStyle: 'none', margin: 0, padding: 0 });
const Line = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 28px',
  alignItems: 'center',
  gap: 2,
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
    '&::before': { content: '""', width: 9, height: 9, borderRadius: '50%', backgroundColor: tk(theme).hue[hueOf(colorToken)] },
  }),
);

type ProjectLink = (project: ProjectBranch, dot: ReactNode) => ReactNode;

interface TreeProps {
  byParent: ReturnType<typeof projectTree>;
  parentId: string | null;
  depth: number;
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  renderLink: ProjectLink;
}

const Branches = ({ byParent, parentId, depth, collapsed, toggle, renderLink }: TreeProps) => {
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
              {expandable ? (
                <IconButton
                  size="small"
                  aria-label={expanded ? f.collapse(project.name) : f.expand(project.name)}
                  aria-expanded={expanded}
                  onClick={() => toggle(project.id)}
                >
                  <Chevron size={14} aria-hidden />
                </IconButton>
              ) : null}
            </Line>
            {expanded ? (
              <Branches byParent={byParent} parentId={project.id} depth={depth + 1} collapsed={collapsed} toggle={toggle} renderLink={renderLink} />
            ) : null}
          </Row>
        );
      })}
    </List>
  );
};

export const ProjectsNav = ({ projects, collapsed, toggle, renderLink, notice }: {
  projects: readonly ProjectBranch[];
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  renderLink: ProjectLink;
  notice?: string | undefined;
}) => {
  const { t } = useI18n();
  const expanded = !collapsed.has('projects');
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <Group>
      <Heading type="button" aria-expanded={expanded} onClick={() => toggle('projects')}>
        {t('projects')}
        <Chevron size={16} strokeWidth={1.6} aria-hidden />
      </Heading>
      {expanded ? (
        notice === undefined ? (
          <Branches byParent={projectTree(projects)} parentId={null} depth={1} collapsed={collapsed} toggle={toggle} renderLink={renderLink} />
        ) : <Notice>{notice}</Notice>
      ) : null}
    </Group>
  );
};
