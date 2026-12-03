import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BookingTypeHelp } from '../src/components/services/BookingTypeHelp';

// The Booking Type help button (spec 51, gap 6, stage 3): next to the label, it opens what each type is for.

afterEach(cleanup);

describe('BookingTypeHelp', () => {
  it('opens the four definitions and the staff note, and closes again', () => {
    render(<BookingTypeHelp />);
    const button = screen.getByRole('button', { name: 'About booking types' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('region')).toBeNull();

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const panel = screen.getByRole('region', { name: 'About booking types' });
    for (const name of ['Individual', 'Shared', 'Group', 'Resource']) expect(panel.textContent).toContain(name);
    expect(panel.textContent).toContain('for example a massage');
    expect(panel.textContent).toContain('One booking for a party');
    expect(panel.textContent).toContain('Requires Dedicated Staff');

    fireEvent.click(button);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('closes on Escape and gives the focus back to the button', () => {
    render(<BookingTypeHelp />);
    const button = screen.getByRole('button', { name: 'About booking types' });
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('closes on a click elsewhere', () => {
    render(<div><BookingTypeHelp /><p>Outside</p></div>);
    fireEvent.click(screen.getByRole('button', { name: 'About booking types' }));
    fireEvent.mouseDown(screen.getByText('Outside'));
    expect(screen.queryByRole('region')).toBeNull();
  });
});
