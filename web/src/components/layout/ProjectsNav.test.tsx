import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ProjectsNav } from './ProjectsNav.js';

const projects = [
  { id: 'life', name: 'Life', color: 'green', parentId: null },
  { id: 'home', name: 'Home', color: 'blue', parentId: 'life' },
];

describe('ProjectsNav', () => {
  it('adds a project from the heading and edits any row from the keyboard', async () => {
    const onAddProject = vi.fn();
    const onEditProject = vi.fn();
    render(
      <ProjectsNav projects={projects} collapsed={new Set()} toggle={() => undefined} renderLink={(project) => <a href={`#${project.id}`}>{project.name}</a>}
        onAddProject={onAddProject} onEditProject={onEditProject} />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Add project' }));
    expect(onAddProject).toHaveBeenCalledTimes(1);

    screen.getByRole('button', { name: 'Edit Home' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onEditProject).toHaveBeenCalledWith(projects[1]);
    expect(screen.getByRole('button', { name: 'Collapse Life' })).toBeInTheDocument();
  });

  it('offers no project actions without handlers', () => {
    render(<ProjectsNav projects={projects} collapsed={new Set()} toggle={() => undefined} renderLink={(project) => <span>{project.name}</span>} />);
    expect(screen.queryByRole('button', { name: 'Add project' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Life' })).not.toBeInTheDocument();
  });
});
