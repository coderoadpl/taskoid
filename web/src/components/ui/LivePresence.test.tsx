import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createTaskoidTheme } from '../../theme/taskoid-theme.js';
import { MOTION } from '../../theme/taskoid-tokens.js';
import { BoardCard } from './BoardCard.js';
import { LivePresenceContext } from './live-presence-context.js';
import { fakePresence } from './live-presence.fixture.js';
import { LiveFlash } from './LivePresence.js';
import { TaskList, TaskRow } from './TaskRow.js';

const reducedMotionRules = () => [...document.styleSheets]
  .flatMap((sheet) => [...sheet.cssRules])
  .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.conditionText.includes('prefers-reduced-motion: reduce'))
  .flatMap((rule) => [...rule.cssRules])
  .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule);

describe('live presence marks', () => {
  it('flashes a row once per change and shows the agent pulse beside the ref while the agent is active', () => {
    const presence = fakePresence();
    const { container } = render(
      <LivePresenceContext value={presence.value}>
        <TaskList>
          <TaskRow title="Watched" shortcutId="tsk_1" taskRef="INB-1" />
          <TaskRow title="Quiet" shortcutId="tsk_2" />
          <TaskRow title="Ghost" />
        </TaskList>
      </LivePresenceContext>,
    );
    expect(container.querySelector('[data-live-flash]')).toBeNull();

    presence.touched.set('tsk_1', 10);
    presence.agents.add('tsk_1');
    act(presence.notify);
    const flash = container.querySelector('[data-live-flash]');
    expect(flash).not.toBeNull();
    expect(container.querySelectorAll('[data-agent-pulse]')).toHaveLength(1);
    const row = screen.getByText('Watched').closest('li');
    expect(row?.textContent).toContain('An agent is working here');
    expect(row?.querySelector('.taskoid-row-ref + .taskoid-row-live [data-agent-pulse]')).not.toBeNull();

    presence.touched.set('tsk_1', 20);
    act(presence.notify);
    expect(container.querySelector('[data-live-flash]')).not.toBe(flash);

    presence.touched.clear();
    presence.agents.clear();
    act(presence.notify);
    expect(container.querySelector('[data-live-flash]')).toBeNull();
    expect(container.querySelector('[data-agent-pulse]')).toBeNull();
  });

  it('marks a row by its live id when it has no shortcut id', () => {
    const presence = fakePresence();
    presence.touched.set('tdo_1', 1);
    presence.agents.add('tdo_1');
    const { container } = render(
      <LivePresenceContext value={presence.value}>
        <TaskList><TaskRow title="Todo" liveId="tdo_1" /></TaskList>
      </LivePresenceContext>,
    );
    expect(container.querySelector('[data-live-flash]')).not.toBeNull();
    expect(container.querySelector('.taskoid-row-live [data-agent-pulse]')).not.toBeNull();
  });

  it('puts the card pulse in the footer after the spacer and before the actions, and renders nothing without a live provider', () => {
    const presence = fakePresence();
    presence.touched.set('tsk_3', 1);
    presence.agents.add('tsk_3');
    const live = render(
      <LivePresenceContext value={presence.value}>
        <ul><BoardCard title="Card" shortcutId="tsk_3" taskRef="INB-3" actions={<button type="button">More</button>} /></ul>
      </LivePresenceContext>,
    );
    expect(live.container.querySelector('[data-live-flash]')).not.toBeNull();
    const pulse = live.container.querySelector('.taskoid-card-spacer + span [data-agent-pulse]');
    expect(pulse).not.toBeNull();
    expect(pulse?.parentElement?.nextElementSibling?.className).toContain('taskoid-card-actions');
    live.unmount();

    const bare = render(<ul><BoardCard title="Card" shortcutId="tsk_3" /></ul>);
    expect(bare.container.querySelector('[data-live-flash]')).toBeNull();
    expect(bare.container.querySelector('[data-agent-pulse]')).toBeNull();
  });

  it('keeps the flash as a short fade under reduced motion while the baseline zeroes every other animation', () => {
    render(
      <ThemeProvider theme={createTaskoidTheme()} storageManager={null}>
        <CssBaseline />
        <LiveFlash touchedAt={1} />
        <span data-testid="plain" />
      </ThemeProvider>,
    );
    const flash = document.querySelector('[data-live-flash]');
    if (flash === null) throw new Error('no flash');
    const rules = reducedMotionRules();
    const zeroing = rules.filter((rule) => rule.style.getPropertyValue('animation-duration') === '0ms');
    expect(zeroing.length).toBeGreaterThan(0);
    expect(zeroing.some((rule) => screen.getByTestId('plain').matches(rule.selectorText))).toBe(true);
    expect(zeroing.some((rule) => flash.matches(rule.selectorText))).toBe(false);
    const own = rules.filter((rule) => flash.matches(rule.selectorText));
    expect(own.map((rule) => rule.style.getPropertyValue('animation'))).toEqual([expect.stringContaining(`${MOTION.fast}ms`)]);
  });
});
