'use client';

import React, { useState } from 'react';
import * as XLSX from 'xlsx';
import { FileSpreadsheet } from 'lucide-react';
import { Member, Card } from '@/types/database';
import { formatDateShortFr, getEffectiveCardStatus } from '@/lib/dates';

interface ExportMembersExcelButtonProps {
  members: (Member & { cards?: Card[] })[];
  statusFilter?: string;
  accountTypeFilter?: string;
  searchQuery?: string;
}

function formatAccountStatus(status: Member['status']): string {
  switch (status) {
    case 'actif':
      return 'Actif';
    case 'inactif':
      return 'Inactif';
    case 'suspendu':
      return 'Suspendu';
    default:
      return status;
  }
}

function formatCardStatusLabel(status: string): string {
  switch (status) {
    case 'active':
      return 'Active';
    case 'expiree':
      return 'Expirée';
    case 'revoquee':
      return 'Révoquée';
    case 'en_attente':
      return 'En attente';
    default:
      return status;
  }
}

export function ExportMembersExcelButton({
  members,
  statusFilter,
  accountTypeFilter,
  searchQuery,
}: ExportMembersExcelButtonProps) {
  const [exporting, setExporting] = useState(false);

  const handleExport = () => {
    if (!members || members.length === 0) return;

    const filterLabel = statusFilter
      ? statusFilter === 'actif'
        ? 'Membres Actifs'
        : statusFilter === 'inactif'
        ? 'Membres Inactifs'
        : statusFilter
      : 'Tous les membres';

    const confirmed =
      typeof window !== 'undefined'
        ? window.confirm(
            `CONFIRMATION D'EXPORT EXCEL\n\n` +
              `Voulez-vous extraire le fichier Excel (.xlsx) selon le filtrage actuel ?\n\n` +
              `• Filtre appliqué : ${filterLabel}\n` +
              (searchQuery?.trim() ? `• Recherche : "${searchQuery.trim()}"\n` : '') +
              `• Nombre de membres : ${members.length}\n\n` +
              `Cliquez sur OK pour télécharger le fichier.`
          )
        : true;

    if (!confirmed) return;

    setExporting(true);
    try {
      const rows = members.map((member) => {
        const sortedCards = [...(member.cards || [])].sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        const activeCard = sortedCards.find((c) => c.status === 'active');
        const displayCard = activeCard || sortedCards[0] || null;
        const effectiveCardStatus = displayCard
          ? formatCardStatusLabel(getEffectiveCardStatus(displayCard, member))
          : 'Aucune carte';

        return {
          'Code Client': member.client_code || member.member_code || '',
          'Nom': member.last_name || '',
          'Prénom': member.first_name || '',
          'Téléphone': member.phone || '',
          'Type de Compte': member.account_type || '',
          'Statut du Compte': formatAccountStatus(member.status),
          'Identifiant Carte': displayCard ? displayCard.card_identifier : '',
          'Statut Carte': effectiveCardStatus,
          "Date d'Adhésion": member.created_at ? formatDateShortFr(member.created_at) : '',
          "Date d'Expiration": displayCard?.expires_at
            ? formatDateShortFr(displayCard.expires_at)
            : '',
        };
      });

      const worksheet = XLSX.utils.json_to_sheet(rows);

      // Force text format on Code Client & Téléphone so Excel never strips leading zeros
      const range = XLSX.utils.decode_range(worksheet['!ref'] || 'A1');
      for (let R = 1; R <= range.e.r; R++) {
        for (const C of [0, 3]) {
          const cellRef = XLSX.utils.encode_cell({ r: R, c: C });
          if (worksheet[cellRef]) {
            worksheet[cellRef].t = 's';
            worksheet[cellRef].z = '@';
          }
        }
      }

      // Auto-fit column widths based on headers and content
      const headers = Object.keys(rows[0]);
      worksheet['!cols'] = headers.map((header) => {
        const maxLen = Math.max(
          header.length,
          ...rows.map((row) => String((row as Record<string, string>)[header] ?? '').length)
        );
        return { wch: Math.min(Math.max(maxLen + 4, 12), 40) };
      });

      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Membres Welj');

      const today = new Date().toISOString().split('T')[0];
      const filterParts = ['membres-welj'];
      if (statusFilter) filterParts.push(statusFilter);
      else filterParts.push('tous');
      if (accountTypeFilter) filterParts.push(accountTypeFilter.toLowerCase());
      if (searchQuery && searchQuery.trim()) filterParts.push('recherche');
      filterParts.push(today);

      XLSX.writeFile(workbook, `${filterParts.join('-')}.xlsx`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleExport}
      disabled={exporting || members.length === 0}
      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#16a34a] hover:bg-[#15803d] active:bg-[#166534] text-white font-semibold text-xs border border-[#16a34a] transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shrink-0"
      title={`Exporter ${members.length} membre(s) vers Excel`}
    >
      <FileSpreadsheet size={15} />
      <span>{exporting ? 'Export...' : 'Excel'}</span>
    </button>
  );
}
