import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FieldPalette from './FieldPalette';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));

describe('form field palette', () => {
  let container;
  let root;
  let onFieldAdd;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    root = createRoot(container);
    onFieldAdd = vi.fn();
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  function renderPalette(fileUploadStatus) {
    act(() => root.render(
      <MemoryRouter>
        <FieldPalette onFieldAdd={onFieldAdd} fileUploadStatus={fileUploadStatus} />
      </MemoryRouter>,
    ));
    return [...container.querySelectorAll('button')].find(button => button.textContent.includes('formFields.file.label'));
  }

  it('shows the upload field and upgrade link on a free plan without adding the field', () => {
    const button = renderPalette({ planAllowed: false, ready: false });

    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('tenantTabs.upgrade_required');
    expect(container.querySelector('a[href="/faturalandirma"]').textContent).toBe('formFields.file.viewPlans');
    button.click();
    expect(onFieldAdd).not.toHaveBeenCalled();
  });

  it('allows paid users to add the file field before completing Turnstile setup', () => {
    const button = renderPalette({ planAllowed: true, ready: false, turnstileConfigured: false });

    expect(button.disabled).toBe(false);
    expect(button.textContent).not.toContain('tenantTabs.upgrade_required');
    button.click();
    expect(onFieldAdd).toHaveBeenCalledWith('file');
  });

  it('disables the file field while plan access is unknown and leaves other fields usable', () => {
    const button = renderPalette(undefined);

    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('formFields.file.checking');
    expect(container.querySelector('a[href="/faturalandirma"]')).toBeNull();
    container.querySelector('button').click();
    expect(onFieldAdd).toHaveBeenCalledWith('text');
  });
});
