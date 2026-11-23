import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ApiError } from '@taskoid/client';
import { appError, forbidden, internal, notFound, workspaceNotFound, validation } from '@taskoid/domain';

import { renderRootErrorFallback } from './RootErrorFallback.js';

const cases = [
  [forbidden('x'), 'You do not have access'],
  [notFound('x'), 'Nothing here'],
  [workspaceNotFound('x'), 'Unknown workspace'],
  [validation('x'), 'That request was invalid'],
  [appError('conflict', 'x'), 'A conflicting change happened'],
  [internal('x'), 'Something went wrong'],
] as const;

describe('renderRootErrorFallback headings', () => {
  it.each(cases)('maps the %# taxonomy code to its heading', (error, heading) => {
    render(renderRootErrorFallback(new ApiError(error)));

    expect(screen.getByRole('alert')).toHaveTextContent(heading);
  });
});
