import React from 'react';

export const metadata = {
    title: 'Table Hub | SpellTable',
    description: 'Player table display with initiative and handouts.',
};

export default function TableLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    return <>{children}</>;
}
