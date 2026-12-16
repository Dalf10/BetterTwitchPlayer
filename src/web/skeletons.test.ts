// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  createCategoryDetailSkeleton,
  createCategorySkeletonGrid,
  createEmptyState,
  createHomeSkeleton,
  createMediaCardSkeletonGrid,
  createProfileSkeleton,
  createSearchSkeleton,
  createStreamSkeletonGrid,
  setButtonLoading,
} from './skeletons';

describe('skeleton loaders, spinners and empty states', () => {
  it('builds shimmer skeleton fragments with expected counts', () => {
    expect(createStreamSkeletonGrid(6).querySelectorAll('.btp-skel-card')).toHaveLength(6);
    expect(createMediaCardSkeletonGrid(4).querySelectorAll('.btp-skel-card.is-media')).toHaveLength(4);
    expect(createCategorySkeletonGrid(5).querySelectorAll('.btp-skel-cat-card')).toHaveLength(5);

    const home = createHomeSkeleton();
    expect(home.querySelector('.btp-skel-hero')).not.toBeNull();
    expect(home.querySelectorAll('.btp-skel-card')).toHaveLength(8);

    expect(createCategoryDetailSkeleton().querySelector('.btp-skel-dir-hero')).not.toBeNull();
    expect(createProfileSkeleton().querySelector('.btp-skel-profile')).not.toBeNull();
    expect(createSearchSkeleton().querySelectorAll('.btp-skel-search-card')).toHaveLength(4);
  });

  it('toggles button loading state cleanly and builds accessible empty state panels', () => {
    const btn = document.createElement('button');
    setButtonLoading(btn, true, 'Carica altri');
    expect(btn.disabled).toBe(true);
    expect(btn.classList.contains('is-loading')).toBe(true);
    expect(btn.querySelector('.btp-spinner')).not.toBeNull();

    setButtonLoading(btn, false, 'Carica altri');
    expect(btn.disabled).toBe(false);
    expect(btn.classList.contains('is-loading')).toBe(false);
    expect(btn.textContent).toBe('Carica altri');

    const empty = createEmptyState('Nessuna live', 'Riprova più tardi', 'live');
    expect(empty.getAttribute('role')).toBe('status');
    expect(empty.querySelector('svg')).not.toBeNull();
    expect(empty.querySelector('strong')?.textContent).toBe('Nessuna live');
    expect(empty.querySelector('p')?.textContent).toBe('Riprova più tardi');
  });
});
