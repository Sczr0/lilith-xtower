// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FeedbackForm } from '../FeedbackForm';

const { submitFeedbackMock } = vi.hoisted(() => ({
  submitFeedbackMock: vi.fn(),
}));

vi.mock('../../actions', () => ({
  submitFeedback: submitFeedbackMock,
}));

describe('FeedbackForm', () => {
  beforeEach(() => {
    submitFeedbackMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('preserves form input on failed submission and unexpected rejection, and resets only on success', async () => {
    submitFeedbackMock
      .mockResolvedValueOnce({ success: false, message: '内容不符合要求' })
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce({ success: true, message: '提交成功' });

    const { container } = render(<FeedbackForm />);
    const textarea = container.querySelector('textarea[name="content"]') as HTMLTextAreaElement;
    const form = container.querySelector('form') as HTMLFormElement;

    fireEvent.change(textarea, { target: { value: '我的宝贵建议' } });

    // 1. Server action returns failure -> message rendered, input preserved
    fireEvent.submit(form);
    expect(await screen.findByText('内容不符合要求')).toBeTruthy();
    expect(textarea.value).toBe('我的宝贵建议');

    // 2. Server action rejects -> error rendered cleanly, input preserved
    fireEvent.submit(form);
    expect(await screen.findByText('Network offline')).toBeTruthy();
    expect(textarea.value).toBe('我的宝贵建议');

    // 3. Server action succeeds -> success message rendered and form reset
    fireEvent.submit(form);
    expect(await screen.findByText('提交成功')).toBeTruthy();
    await waitFor(() => {
      expect(textarea.value).toBe('');
    });
  });
});
