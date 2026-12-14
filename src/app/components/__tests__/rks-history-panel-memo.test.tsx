// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RksHistoryPanel } from '../RksHistoryPanel';

const { chartRenderMock, getRksHistoryMock } = vi.hoisted(() => ({
  chartRenderMock: vi.fn(),
  getRksHistoryMock: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));

vi.mock('next-themes', () => ({
  useTheme: () => ({ theme: 'light', resolvedTheme: 'light' }),
}));

vi.mock('../../lib/api/score', () => ({
  ScoreAPI: {
    getRksHistory: getRksHistoryMock,
  },
}));

vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => {
    const MockECharts = (props: { option: unknown }) => {
      chartRenderMock(props.option);
      return <div data-testid="mock-echarts" />;
    };
    return MockECharts;
  },
}));

describe('RksHistoryPanel memoization', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('does not re-render RksHistoryPanel or ECharts when parent state changes on typing', async () => {
    getRksHistoryMock.mockResolvedValue({
      currentRks: 15.2,
      peakRks: 15.2,
      total: 2,
      items: [
        { createdAt: '2026-01-02T00:00:00Z', rks: 15.2, rksJump: 0.1 },
        { createdAt: '2026-01-01T00:00:00Z', rks: 15.1, rksJump: 0.1 },
      ],
    });

    function ParentWrapper() {
      const [query, setQuery] = useState('');
      return (
        <div>
          <input aria-label="search" value={query} onChange={(e) => setQuery(e.target.value)} />
          <RksHistoryPanel showTitle={true} />
        </div>
      );
    }

    render(<ParentWrapper />);
    await waitFor(() => {
      expect(screen.getByTestId('mock-echarts')).toBeTruthy();
    });

    const rendersBeforeTyping = chartRenderMock.mock.calls.length;

    const input = screen.getByLabelText('search');
    await act(async () => {
      fireEvent.change(input, { target: { value: 'a' } });
      fireEvent.change(input, { target: { value: 'ab' } });
      fireEvent.change(input, { target: { value: 'abc' } });
    });

    expect(chartRenderMock).toHaveBeenCalledTimes(rendersBeforeTyping);
  });
});
