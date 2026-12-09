import { describe, expect, it } from 'vitest';
import { hasOpenModalDialog, isEditableKeyTarget } from './keyboard-guards.ts';

describe('keyboard-guards (#2087)', () => {
  it('classifies editable text controls, non-text inputs, and contentEditable targets', () => {
    expect(isEditableKeyTarget(null)).toBe(false);
    expect(isEditableKeyTarget(undefined)).toBe(false);
    expect(isEditableKeyTarget({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false);
    expect(isEditableKeyTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(isEditableKeyTarget({ tagName: 'select' } as unknown as EventTarget)).toBe(true);
    expect(isEditableKeyTarget({ tagName: 'INPUT', type: 'text' } as unknown as EventTarget)).toBe(
      true,
    );
    expect(isEditableKeyTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableKeyTarget({ tagName: 'INPUT', type: ' CHECKBOX ' } as unknown as EventTarget),
    ).toBe(false);
    expect(isEditableKeyTarget({ tagName: 'INPUT', type: 'range' } as unknown as EventTarget)).toBe(
      false,
    );
    expect(
      isEditableKeyTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({
        tagName: 'DIV',
        contentEditable: 'plaintext-only',
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({ tagName: 'DIV', contentEditable: '' } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({
        tagName: 'DIV',
        isContentEditable: false,
        contentEditable: 'true',
      } as unknown as EventTarget),
    ).toBe(false);
  });

  it('recognizes text nodes nested inside contentEditable parents', () => {
    const editableTextNode = {
      nodeType: 3,
      parentElement: { tagName: 'SPAN', isContentEditable: true },
    } as unknown as EventTarget;
    const plainTextNode = {
      nodeType: 3,
      parentElement: { tagName: 'SPAN', isContentEditable: false },
    } as unknown as EventTarget;
    expect(isEditableKeyTarget(editableTextNode)).toBe(true);
    expect(isEditableKeyTarget(plainTextNode)).toBe(false);
  });

  it('guards hasOpenModalDialog against stub documents returning undefined or throwing', () => {
    const stubUndefined = {
      querySelector: () => undefined as unknown as Element | null,
    };
    const stubNull = {
      querySelector: () => null,
    };
    const stubOpen = {
      querySelector: () => ({ tagName: 'DIALOG' }) as unknown as Element,
    };
    const stubThrowing = {
      querySelector: () => {
        throw new Error('detached document');
      },
    };
    expect(hasOpenModalDialog(stubUndefined)).toBe(false);
    expect(hasOpenModalDialog(stubNull)).toBe(false);
    expect(hasOpenModalDialog(stubOpen)).toBe(true);
    expect(hasOpenModalDialog(stubThrowing)).toBe(false);
    expect(hasOpenModalDialog({} as unknown as Pick<Document, 'querySelector'>)).toBe(false);
  });
});
