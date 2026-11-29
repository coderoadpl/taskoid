import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '@taskoid/client';
import { unauthorized } from '@taskoid/domain';

import { LocaleProvider } from './i18n/locale.js';
import { reportError } from './observability.js';
import { RootErrorFallback, renderRootErrorFallback, RouteErrorFallback } from './RootErrorFallback.js';

vi.mock('./observability.js', () => ({ activeTraceId: () => undefined, reportError: vi.fn() }));

it('reports router failures and renders the localized fallback without exposing raw errors', () => {
  const error = new Error('Internal diagnostic');
  render(<LocaleProvider workspaceLocale="pl"><RouteErrorFallback error={error} reset={vi.fn()} /></LocaleProvider>);

  const alert = screen.getByRole('alert');
  expect(alert).toHaveTextContent('Coś poszło nie tak');
  expect(alert).not.toHaveTextContent(error.message);
  expect(reportError).toHaveBeenCalledWith(error);
});

describe('renderRootErrorFallback', () => {
  it('maps an ApiError to its taxonomy heading and message', () => {
    render(renderRootErrorFallback(new ApiError(unauthorized('Your session expired'))));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Your session has ended');
    expect(alert).toHaveTextContent('Your session expired');
  });

  it('falls back to a generic heading for a non-ApiError throw', () => {
    render(renderRootErrorFallback(new Error('boom')));

    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
  });
});

describe('RootErrorFallback', () => {
  it('renders the active trace id when one is present', () => {
    render(<RootErrorFallback error={new Error('boom')} traceId="0af7651916cd43dd8448eb211c80319c" />);

    expect(screen.getByRole('alert')).toHaveTextContent('Trace ID: 0af7651916cd43dd8448eb211c80319c');
  });

  it('omits the trace id line when tracing is inactive', () => {
    render(<RootErrorFallback error={new Error('boom')} traceId={undefined} />);

    expect(screen.getByRole('alert')).not.toHaveTextContent('Trace ID');
  });
});
