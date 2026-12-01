// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TurnFileReview } from '../src/features/file-undo/turn-file-review.js';
const review = {
  turnId: 't',
  files: [
    { path: 'a.ts', existedBefore: true, previousContent: 'before', afterContent: 'after' },
    {
      path: 'legacy',
      existedBefore: true,
      previousContent: 'old',
      unavailableReason: 'legacy-snapshot',
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('loads review on demand and requires a second explicit confirmation before restoring', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(review)))
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          projectId: 'p',
          turnId: 't',
          operationId: 'op',
          requestId: 'req',
          results: [
            { path: 'a.ts', status: 'restored', reason: 'restored-before-state' },
            { path: 'legacy', status: 'unavailable', reason: 'legacy-snapshot' },
          ],
        }),
      ),
    )
    .mockResolvedValue(new Response(JSON.stringify(review)));
  vi.stubGlobal('fetch', fetchMock);
  render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  await screen.findByText('a.ts');
  expect(screen.getByText(/旧快照缺少成功写入证明/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '撤销本轮文件改动' }));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/其他进程或后续修改/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '确认撤销' }));
  await screen.findByText(/已恢复/);
  expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST');
  const body = JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string);
  expect(body).toMatchObject({
    turnId: 't',
    operationId: expect.any(String),
    requestId: expect.any(String),
  });
});
it('retains exact request identity after an ambiguous network failure', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(review)))
    .mockRejectedValueOnce(Error('offline'))
    .mockRejectedValueOnce(Error('offline'));
  vi.stubGlobal('fetch', fetchMock);
  render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  await screen.findByText('a.ts');
  fireEvent.click(screen.getByRole('button', { name: '撤销本轮文件改动' }));
  fireEvent.click(screen.getByRole('button', { name: '确认撤销' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: '重试原请求' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(fetchMock.mock.calls[2]?.[1]?.body);
});

it('resumes a durable pending operation with its original request identity after remount', async () => {
  const pending = {
    ...review,
    operation: {
      projectId: 'p',
      turnId: 't',
      operationId: 'pending-op',
      requestId: 'pending-request',
      status: 'pending',
      results: [{ path: 'a.ts', status: 'restored', reason: 'restored-before-state' }],
    },
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(pending)))
    .mockRejectedValueOnce(Error('offline'));
  vi.stubGlobal('fetch', fetchMock);
  render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  await screen.findByRole('button', { name: '继续未完成请求' });
  fireEvent.click(screen.getByRole('button', { name: '继续未完成请求' }));
  await screen.findByRole('alert');
  expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string)).toEqual({
    turnId: 't',
    operationId: 'pending-op',
    requestId: 'pending-request',
  });
});

const grown = {
  turnId: 't',
  files: [
    {
      path: 'src/new.ts',
      existedBefore: false,
      previousContent: '',
      afterContent: 'a\nb\nc\nd\n',
    },
    {
      path: 'src/lib/edit.ts',
      existedBefore: true,
      previousContent: 'one\ntwo\nthree\n',
      afterContent: 'one\n2\nthree\nfour\n',
    },
    {
      path: 'trim.ts',
      existedBefore: true,
      previousContent: 'x\ny\nz\n',
      afterContent: 'x\n',
    },
  ],
};

it('shows the totals, per-file counts and a bar proportional to additions and removals', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(grown))));
  render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  await screen.findByText('3 个文件已更改 · 6 处新增 · 3 处删除');
  const rows = screen.getAllByRole('button', { name: /Diff$/ });
  expect(rows).toHaveLength(3);
  expect(rows[0]?.textContent).toContain('new.ts');
  expect(rows[0]?.textContent).toContain('+4');
  expect(rows[0]?.textContent).not.toContain('-0');
  expect(rows[0]?.textContent).not.toContain('-');
  expect(rows[1]?.textContent).toContain('+2-1');
  expect(rows[2]?.textContent).toContain('-2');
  expect(rows[2]?.textContent).not.toContain('+0');
  const bars = [...document.querySelectorAll<HTMLElement>('.turn-changes-bar')];
  expect(bars.map((bar) => bar.dataset.added)).toEqual(['5', '3', '0']);
  expect(bars[1]?.querySelectorAll('.is-added')).toHaveLength(3);
  expect(bars[1]?.querySelectorAll('.is-removed')).toHaveLength(2);
});

it('omits the removal total when nothing was removed', async () => {
  const onlyNew = { turnId: 't', files: [grown.files[0]!] };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(onlyNew))));
  render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  await screen.findByText('1 个文件已更改 · 4 处新增');
});

it('expands a file diff on click and collapses it on the next click', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(grown))));
  render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  const row = await screen.findByRole('button', { name: '查看 src/new.ts Diff' });
  expect(row.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelector('.turn-changes-diff')).not.toBeNull();
  fireEvent.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector('.turn-changes-diff')).toBeNull();
});

it('renders nothing when the review has no files', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ turnId: 't', files: [] })));
  vi.stubGlobal('fetch', fetchMock);
  const view = render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  expect(view.container.innerHTML).toBe('');
});

it('lists unavailable files with their reason and no counts', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(review))));
  render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  await screen.findByText('legacy');
  expect(screen.getByText(/无法安全撤销：旧快照缺少成功写入证明/)).toBeTruthy();
  expect(document.querySelectorAll('.turn-changes-bar')).toHaveLength(1);
});

it('omits a zero addition count in the title for a delete-only turn', async () => {
  const onlyTrim = { turnId: 't', files: [grown.files[2]!] };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(onlyTrim))));
  render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  await screen.findByText('1 个文件已更改 · 2 处删除');
  expect(document.querySelector('.turn-changes-count.is-added')).toBeNull();
});

it('opens the changed-files panel from the header button', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(grown))));
  const open = vi.fn();
  render(
    <TurnFileReview
      projectId="p"
      sessionId="s"
      turnId="t"
      disabled={false}
      onOpenChangedFiles={open}
    />,
  );
  const button = await screen.findByRole('button', { name: '在改动文件面板中查看' });
  expect(button.getAttribute('title')).toBe('在改动文件面板中查看');
  fireEvent.click(button);
  expect(open).toHaveBeenCalledTimes(1);
});

it('has no panel button without a handler', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(grown))));
  render(<TurnFileReview projectId="p" sessionId="s" turnId="t" disabled={false} />);
  await screen.findByText('3 个文件已更改 · 6 处新增 · 3 处删除');
  expect(screen.queryByRole('button', { name: '在改动文件面板中查看' })).toBeNull();
});
