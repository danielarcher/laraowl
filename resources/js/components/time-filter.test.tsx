import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { inertiaMock, page } from '@/test/inertia-mock';

vi.mock('@inertiajs/react', () => inertiaMock);

const { TimeFilter } = await import('@/components/time-filter');

function periodLinks() {
    const tabs = screen.getByRole('link', { name: '1H' }).parentElement!;

    return within(tabs).getAllByRole('link');
}

describe('time filter', () => {
    it('offers 3 and 6 hours between the last hour and the last day', () => {
        page.url = '/archer/servers/3?period=24h';
        page.props = { period: '24h' };

        render(<TimeFilter />);

        expect(periodLinks().map((link) => link.textContent)).toEqual([
            '1H',
            '3H',
            '6H',
            '24H',
            '7D',
            '14D',
            '30D',
        ]);
        expect(
            screen.getByRole('link', { name: '3H' }).getAttribute('href'),
        ).toBe('/archer/servers/3?period=3h');
        expect(
            screen.getByRole('link', { name: '6H' }).getAttribute('href'),
        ).toBe('/archer/servers/3?period=6h');
    });

    it('marks the chosen period, dropping a custom range from the link', () => {
        page.url =
            '/archer/servers/3?period=custom&from=2026-12-01&to=2026-12-02T23:59:59';
        page.props = {
            period: 'custom',
            from: '2026-12-01',
            to: '2026-12-02T23:59:59',
        };

        render(<TimeFilter />);

        const sixHours = screen.getByRole('link', { name: '6H' });
        expect(sixHours.getAttribute('href')).toBe(
            '/archer/servers/3?period=6h',
        );
        expect(sixHours.getAttribute('aria-current')).toBeNull();

        fireEvent.click(sixHours);

        expect(sixHours.getAttribute('aria-current')).toBe('true');
    });
});
