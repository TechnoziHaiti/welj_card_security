'use client';

import React, { useState, useEffect } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  User,
  CreditCard,
  QrCode,
  ShieldAlert,
  RefreshCw,
  RotateCcw,
  Trash2,
  CheckCircle2,
  Clock,
  Edit2,
  Save,
  X,
  PlusCircle,
  AlertCircle,
  Loader2,
  Calendar,
  Lock,
} from 'lucide-react';
import { StatusBadge } from '@/components/StatusBadge';
import { QrCodeModal } from '@/components/QrCodeModal';
import { createClient } from '@/lib/supabase/client';
import { formatDateFr, formatDateTimeFr, calculateExpirationDate, getEffectiveCardStatus, formatDateShortFr } from '@/lib/dates';
import { generateSecureToken, hashToken, generateCardIdentifier } from '@/lib/crypto';
import { generateQrDataUrl, getVerificationUrl } from '@/lib/qr';
import { Member, Card, MemberStatus, AccountType } from '@/types/database';

interface Props {
  initialMember: Member;
  initialCards: Card[];
  isAdmin?: boolean;
}

export function MemberDetailClient({ initialMember, initialCards, isAdmin = true }: Props) {
  const router = useRouter();
  const supabase = createClient();

  const [member, setMember] = useState<Member>(initialMember);
  const [cards, setCards] = useState<Card[]>(initialCards);

  // Mode Édition
  const [isEditing, setIsEditing] = useState(false);
  const [editFirstName, setEditFirstName] = useState(member.first_name);
  const [editLastName, setEditLastName] = useState(member.last_name);
  const [editPhone, setEditPhone] = useState(member.phone || '');
  const [editClientCode, setEditClientCode] = useState(member.client_code || member.member_code || '');
  const [editAccountType, setEditAccountType] = useState<AccountType>(member.account_type);
  const [editAdhesionDate, setEditAdhesionDate] = useState(
    member.created_at ? new Date(member.created_at).toISOString().split('T')[0] : ''
  );
  const [savingEdit, setSavingEdit] = useState(false);

  // Actions Cartes
  const [actionLoading, setActionLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  // Modal QR Code
  const [activeModalCard, setActiveModalCard] = useState<Card | null>(null);
  const [rawModalToken, setRawModalToken] = useState<string | null>(null);
  const [showQrModal, setShowQrModal] = useState(false);

  // Sauvegarde des modifications
  const handleSaveMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEdit(true);
    setMessage(null);

    try {
      const editCode = editClientCode.trim();
      const cleanedPhone = editPhone.trim() || null;
      const updatedAdhesionIso = editAdhesionDate
        ? new Date(`${editAdhesionDate}T12:00:00.000Z`).toISOString()
        : member.created_at;

      let data: any = null;
      let error: any = null;

      const firstAttempt = await supabase
        .from('members')
        .update({
          first_name: editFirstName.trim(),
          last_name: editLastName.trim(),
          phone: cleanedPhone,
          member_code: editCode,
          client_code: editCode,
          account_type: editAccountType,
          created_at: updatedAdhesionIso,
        })
        .eq('id', member.id)
        .select()
        .single();

      if (!firstAttempt.error && firstAttempt.data) {
        data = firstAttempt.data;
      } else {
        const errorText = `${firstAttempt.error?.message || ''} ${firstAttempt.error?.details || ''}`;

        // Si la colonne 'member_code' n'est pas dans le schéma Supabase
        if (errorText.includes('member_code')) {
          const retryClientOnly = await supabase
            .from('members')
            .update({
              first_name: editFirstName.trim(),
              last_name: editLastName.trim(),
              phone: cleanedPhone,
              client_code: editCode,
              account_type: editAccountType,
              created_at: updatedAdhesionIso,
            })
            .eq('id', member.id)
            .select()
            .single();
          data = retryClientOnly.data;
          error = retryClientOnly.error;
        }
        // Si la colonne 'client_code' n'est pas dans le schéma Supabase
        else if (errorText.includes('client_code') || firstAttempt.error?.code === 'PGRST204') {
          const retryMemberOnly = await supabase
            .from('members')
            .update({
              first_name: editFirstName.trim(),
              last_name: editLastName.trim(),
              phone: cleanedPhone,
              member_code: editCode,
              account_type: editAccountType,
              created_at: updatedAdhesionIso,
            })
            .eq('id', member.id)
            .select()
            .single();
          data = retryMemberOnly.data;
          error = retryMemberOnly.error;
        } else {
          error = firstAttempt.error;
        }
      }

      if (error || !data) {
        throw new Error(error?.message || 'Erreur lors de la mise à jour.');
      }

      setMember(data as Member);

      // La date d’adhésion pilote la date de validité des cartes actives du membre.
      const activeCards = cards.filter((card) =>
        card.status !== 'revoquee' && card.status !== 'expiree'
      );

      for (const card of activeCards) {
        const expiresAt = calculateExpirationDate(new Date(updatedAdhesionIso));
        const { data: updatedCard, error: cardUpdateError } = await supabase
          .from('cards')
          .update({
            created_at: updatedAdhesionIso,
            expires_at: expiresAt.toISOString(),
          })
          .eq('id', card.id)
          .select()
          .single();

        if (cardUpdateError) {
          throw new Error(`Erreur lors de la mise à jour de la carte ${card.card_identifier}: ${cardUpdateError.message}`);
        }

        if (updatedCard) {
          setCards((currentCards) =>
            currentCards.map((currentCard) =>
              currentCard.id === card.id ? (updatedCard as Card) : currentCard
            )
          );
        }
      }

      setIsEditing(false);
      setMessage({ text: 'Informations du membre mises à jour avec succès.', type: 'success' });
      router.refresh();
    } catch (err: any) {
      setMessage({ text: err?.message || 'Erreur lors de l\'enregistrement.', type: 'error' });
    } finally {
      setSavingEdit(false);
    }
  };

  // Bascule du statut du membre (Actif / Inactif / Suspendu)
  const handleToggleMemberStatus = async (newStatus: MemberStatus) => {
    setActionLoading(true);
    setMessage(null);

    try {
      const { data, error } = await supabase
        .from('members')
        .update({ status: newStatus })
        .eq('id', member.id)
        .select()
        .single();

      if (error || !data) {
        throw new Error(error?.message || 'Erreur lors du changement de statut.');
      }

      setMember(data as Member);
      setMessage({ text: `Statut du membre changé en "${newStatus}".`, type: 'success' });
      router.refresh();
    } catch (err: any) {
      setMessage({ text: err?.message || 'Erreur.', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  // Création d'une nouvelle carte
  const handleCreateNewCard = async () => {
    if (member.status !== 'actif') {
      setMessage({ text: 'Impossible d\'émettre une carte pour un membre inactif.', type: 'error' });
      return;
    }

    setActionLoading(true);
    setMessage(null);

    try {
      const rawToken = generateSecureToken(32);
      const tokenHash = hashToken(rawToken);
      const existingCount = cards.filter((c) => c.member_id === member.id).length;
      const baseCode = member.client_code || member.member_code || 'MEMBRE';
      const cardIdentifier = generateCardIdentifier(baseCode, existingCount > 0 ? `R${existingCount}` : undefined);
      const cardCreationDate = new Date(member.created_at);
      const expiresAt = calculateExpirationDate(cardCreationDate);

      const { data, error } = await supabase
        .from('cards')
        .insert({
          member_id: member.id,
          card_identifier: cardIdentifier,
          qr_token_hash: tokenHash,
          created_at: cardCreationDate.toISOString(),
          expires_at: expiresAt.toISOString(),
          status: 'active',
        })
        .select()
        .single();

      if (error || !data) {
        throw new Error(error?.message || 'Erreur lors de l\'émission de la carte.');
      }

      setCards([data as Card, ...cards]);
      setActiveModalCard(data as Card);
      setRawModalToken(rawToken);
      setShowQrModal(true);
      setMessage({ text: 'Nouvelle carte émise avec succès.', type: 'success' });
      router.refresh();
    } catch (err: any) {
      setMessage({ text: err?.message || 'Erreur création carte.', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  // Renouvellement de carte (invalide l'ancienne et crée la nouvelle)
  const handleRenewCard = async (oldCard: Card) => {
    if (member.status !== 'actif') {
      setMessage({ text: 'Le compte du membre doit être actif pour renouveler sa carte.', type: 'error' });
      return;
    }

    const confirmed = typeof window !== 'undefined'
      ? window.confirm(
          `CONFIRMATION WEB - RENOUVELLEMENT DE CARTE\n\n` +
          `Confirmer le renouvellement de la carte ${oldCard.card_identifier} pour ${member.first_name} ${member.last_name} pour 1 an ?\n\n` +
          `• L'ancienne carte sera immédiatement révoquée.\n` +
          `• Un nouveau QR Code officiel et sécurisé sera émis.\n\n` +
          `Cliquez sur OK pour confirmer ou Annuler pour abandonner.`
        )
      : true;

    if (!confirmed) {
      return;
    }

    setActionLoading(true);
    setMessage(null);

    try {
      const now = new Date();
      // 1. Révocation de l'ancienne carte
      await supabase
        .from('cards')
        .update({
          status: 'revoquee',
          revoked_at: now.toISOString(),
        })
        .eq('id', oldCard.id);

      // 2. Création de la nouvelle carte liée
      const rawToken = generateSecureToken(32);
      const tokenHash = hashToken(rawToken);
      const existingCount = cards.filter((c) => c.member_id === member.id).length;
      const baseCode = member.client_code || member.member_code || 'MEMBRE';
      const cardIdentifier = generateCardIdentifier(baseCode, `R${existingCount}`);
      const cardCreationDate = new Date(member.created_at);
      const expiresAt = calculateExpirationDate(cardCreationDate);

      const { data: newCard, error: newCardError } = await supabase
        .from('cards')
        .insert({
          member_id: member.id,
          card_identifier: cardIdentifier,
          qr_token_hash: tokenHash,
          created_at: cardCreationDate.toISOString(),
          expires_at: expiresAt.toISOString(),
          status: 'active',
          renewed_from_card_id: oldCard.id,
        })
        .select()
        .single();

      if (newCardError || !newCard) {
        throw new Error(newCardError?.message || 'Erreur renouvellement.');
      }

      // Mise à jour de la liste locale
      setCards([
        newCard as Card,
        ...cards.map((c) => (c.id === oldCard.id ? { ...c, status: 'revoquee' as const, revoked_at: now.toISOString() } : c)),
      ]);

      setActiveModalCard(newCard as Card);
      setRawModalToken(rawToken);
      setShowQrModal(true);
      setMessage({ text: `Carte renouvelée ! Nouvelle référence : ${newCard.card_identifier}`, type: 'success' });
      router.refresh();
    } catch (err: any) {
      setMessage({ text: err?.message || 'Erreur lors du renouvellement.', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  // Remplacement de carte (Perte / Détérioration) : Conserve la date d'expiration actuelle (continuité)
  const handleReplaceCard = async (oldCard: Card) => {
    if (member.status !== 'actif') {
      setMessage({ text: 'Le compte du membre doit être actif pour remplacer sa carte.', type: 'error' });
      return;
    }

    const memberName = `${member.first_name} ${member.last_name}`;
    const expirationFormatted = formatDateFr(oldCard.expires_at);

    const confirmed = typeof window !== 'undefined'
      ? window.confirm(
          `CONFIRMATION - REMPLACEMENT DE CARTE (PERTE / VOL)\n\n` +
          `Voulez-vous émettre une carte de remplacement pour ${memberName} (${oldCard.card_identifier}) ?\n\n` +
          `🔒 CONTINUITÉ ET SÉCURITÉ :\n` +
          `• L'ancienne carte physique sera immédiatement RÉVOQUÉE et invalidée.\n` +
          `• La nouvelle carte CONSERVERA la date d'expiration actuelle (${expirationFormatted}).\n` +
          `• Un nouveau QR Code officiel et sécurisé sera généré.\n\n` +
          `Cliquez sur OK pour confirmer le remplacement.`
        )
      : true;

    if (!confirmed) return;

    setActionLoading(true);
    setMessage(null);

    try {
      const now = new Date();

      // 1. Révocation immédiate de l'ancienne carte
      const { error: revokeError } = await supabase
        .from('cards')
        .update({
          status: 'revoquee',
          revoked_at: now.toISOString(),
        })
        .eq('id', oldCard.id);

      if (revokeError) {
        throw new Error(revokeError.message || 'Erreur lors de la révocation de l\'ancienne carte.');
      }

      // 2. Création de la nouvelle carte liée avec la MÊME date d'expiration (continuité)
      const rawToken = generateSecureToken(32);
      const tokenHash = hashToken(rawToken);
      const existingCount = cards.filter((c) => c.member_id === member.id).length;
      const baseCode = member.client_code || member.member_code || 'MEMBRE';
      const cardIdentifier = generateCardIdentifier(baseCode, `R${existingCount}`);
      const cardCreationDate = new Date(member.created_at);
      const replacementExpiresAt = calculateExpirationDate(cardCreationDate);

      const { data: newCard, error: newCardError } = await supabase
        .from('cards')
        .insert({
          member_id: member.id,
          card_identifier: cardIdentifier,
          qr_token_hash: tokenHash,
          created_at: cardCreationDate.toISOString(),
          expires_at: replacementExpiresAt.toISOString(),
          status: 'active',
          renewed_from_card_id: oldCard.id,
        })
        .select()
        .single();

      if (newCardError || !newCard) {
        throw new Error(newCardError?.message || 'Erreur lors de la création de la carte de remplacement.');
      }

      // 3. Mise à jour de la liste locale
      setCards([
        newCard as Card,
        ...cards.map((c) => (c.id === oldCard.id ? { ...c, status: 'revoquee' as const, revoked_at: now.toISOString() } : c)),
      ]);

      setActiveModalCard(newCard as Card);
      setRawModalToken(rawToken);
      setShowQrModal(true);

      setMessage({
        text: `Carte remplacée avec succès ! Nouvel identifiant : ${newCard.card_identifier}. Date d'expiration conservée au ${expirationFormatted}.`,
        type: 'success',
      });
      router.refresh();
    } catch (err: any) {
      setMessage({ text: err?.message || 'Erreur lors du remplacement.', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  // Révocation d'une carte
  const handleRevokeCard = async (cardToRevoke: Card) => {
    if (!confirm(`Êtes-vous certain de vouloir RÉVOQUER définitivement la carte ${cardToRevoke.card_identifier} ? Cette action est irréversible.`)) {
      return;
    }

    setActionLoading(true);
    setMessage(null);

    try {
      const now = new Date();
      const { data, error } = await supabase
        .from('cards')
        .update({
          status: 'revoquee',
          revoked_at: now.toISOString(),
        })
        .eq('id', cardToRevoke.id)
        .select()
        .single();

      if (error || !data) {
        throw new Error(error?.message || 'Erreur lors de la révocation.');
      }

      setCards(cards.map((c) => (c.id === cardToRevoke.id ? (data as Card) : c)));
      setMessage({ text: `Carte ${cardToRevoke.card_identifier} révoquée.`, type: 'success' });
      router.refresh();
    } catch (err: any) {
      setMessage({ text: err?.message || 'Erreur lors de la révocation.', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  // Suppression définitive d'une carte révoquée
  const handleDeleteCard = async (cardToDelete: Card) => {
    const confirmed = typeof window !== 'undefined'
      ? window.confirm(
          `CONFIRMATION WEB - SUPPRESSION DÉFINITIVE\n\n` +
          `Voulez-vous vraiment supprimer définitivement la carte révoquée ${cardToDelete.card_identifier} ?\n\n` +
          `Cette action supprimera définitivement cet enregistrement de la base de données.`
        )
      : true;

    if (!confirmed) return;

    setActionLoading(true);
    setMessage(null);

    try {
      const { error } = await supabase
        .from('cards')
        .delete()
        .eq('id', cardToDelete.id);

      if (error) throw new Error(error.message || 'Erreur lors de la suppression.');

      setCards(cards.filter((c) => c.id !== cardToDelete.id));
      setMessage({ text: `Carte révoquée ${cardToDelete.card_identifier} supprimée définitivement.`, type: 'success' });
      router.refresh();
    } catch (err: any) {
      setMessage({ text: err?.message || 'Erreur lors de la suppression.', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  // Suppression définitive du membre et révocation automatique de toutes ses cartes
  const handleDeleteMember = async () => {
    const memberName = `${member.first_name} ${member.last_name}`;
    const confirmed = typeof window !== 'undefined'
      ? window.confirm(
          `CONFIRMATION DE SUPPRESSION DÉFINITIVE\n\n` +
          `Voulez-vous vraiment supprimer le membre ${memberName} (${member.client_code || member.member_code}) ?\n\n` +
          `⚠️ CONSÉQUENCE IMMÉDIATE :\n` +
          `• Toutes ses cartes Welj seront immédiatement RÉVOQUÉES et INVALIDÉES.\n` +
          `• Tout scan futur affichera : "Ce compte n'est plus valide".\n\n` +
          `Cliquez sur OK pour confirmer la suppression définitive.`
        )
      : true;

    if (!confirmed) return;

    setActionLoading(true);
    setMessage(null);

    try {
      const res = await fetch(`/api/admin/members/${member.id}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erreur lors de la suppression du membre.');
      }

      router.push('/admin/members');
      router.refresh();
    } catch (err: any) {
      setMessage({ text: err?.message || 'Erreur lors de la suppression.', type: 'error' });
      setActionLoading(false);
    }
  };

  // Carte officielle du membre (active, suspendue, désactivée ou la plus récente)
  const activeCard =
    cards.find((c) => {
      const s = getEffectiveCardStatus(c, member);
      return s === 'active' || s === 'suspendu' || s === 'inactif';
    }) ||
    cards.find((c) => getEffectiveCardStatus(c, member) === 'expiree') ||
    cards[0];
  const [cardQrDataUrl, setCardQrDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (activeCard) {
      const verifyUrl = getVerificationUrl(activeCard.card_identifier);
      generateQrDataUrl(verifyUrl, 260)
        .then(setCardQrDataUrl)
        .catch(() => {});
    } else {
      setCardQrDataUrl(null);
    }
  }, [activeCard?.id, activeCard?.card_identifier]);

  return (
    <div className="space-y-6">
      {/* Navigation et Titre */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            href="/admin/members"
            className="p-2 rounded-xl bg-white hover:bg-stone-50 border border-stone-300 text-slate-700 transition-colors shadow-sm"
          >
            <ArrowLeft size={16} />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-black text-slate-900 tracking-tight">
                {member.first_name} {member.last_name}
              </h1>
              <StatusBadge status={member.status} size="sm" />
            </div>
            <p className="text-xs text-slate-600 font-mono mt-0.5">
              Code Client : <span className="font-bold text-emerald-600">{member.client_code || member.member_code}</span> &bull; Adhérent depuis le {formatDateFr(member.created_at)}
            </p>
          </div>
        </div>

        {/* Indicateur de rôle si non-admin */}
        {!isAdmin && (
          <div className="flex items-center gap-2">
            <div className="px-3 py-1.5 rounded-xl bg-white border border-stone-300 text-[11px] text-slate-600 font-medium shadow-sm">
              Mode Consultation (Lecture seule)
            </div>
          </div>
        )}
      </div>

      {/* Messages d'alerte */}
      {message && (
        <div
          className={`p-3.5 rounded-xl text-xs flex items-center gap-2 border ${
            message.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-transparent text-rose-700 border-rose-400'
          }`}
        >
          {message.type === 'success' ? <CheckCircle2 size={16} className="text-emerald-600" /> : <AlertCircle size={16} className="text-rose-600" />}
          <span>{message.text}</span>
        </div>
      )}

      {/* Grid: Infos Membre et Carte Active */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Colonne 1: Fiche du Membre */}
        <div className="bg-white rounded-2xl border border-stone-300/80 shadow-sm p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <User size={16} className="text-emerald-600" />
              Informations du Membre
            </h2>
            {isAdmin && (!isEditing ? (
              <button
                onClick={() => setIsEditing(true)}
                className="p-1.5 rounded-lg text-stone-400 hover:text-emerald-600 hover:bg-stone-100 transition-colors"
                title="Modifier"
              >
                <Edit2 size={15} />
              </button>
            ) : (
              <button
                onClick={() => setIsEditing(false)}
                className="p-1.5 rounded-lg text-stone-400 hover:text-slate-800 hover:bg-stone-100 transition-colors"
                title="Annuler"
              >
                <X size={15} />
              </button>
            ))}
          </div>

          {!isEditing ? (
            <div className="space-y-4 text-xs">
              <div>
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                  Code Client
                </span>
                <span className="font-mono font-bold text-emerald-600 text-sm mt-0.5 block">
                  {member.client_code || member.member_code}
                </span>
                <span className="text-[10px] text-slate-500">
                  Référence interne ou numéro de dossier client renseigné à la création.
                </span>
              </div>

              <div>
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                  Nom et Prénom
                </span>
                <span className="font-semibold text-slate-900 text-sm mt-0.5 block">
                  {member.last_name} {member.first_name}
                </span>
              </div>

              <div>
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                  Téléphone
                </span>
                <span className="font-semibold text-slate-900 text-xs mt-0.5 block">
                  {member.phone ? member.phone : <span className="text-slate-400 italic font-normal">Non renseigné</span>}
                </span>
              </div>

              <div>
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                  Type de Compte
                </span>
                <span className="inline-block mt-1 px-2.5 py-1 rounded-md bg-stone-100 border border-stone-200 text-slate-800 font-semibold text-xs">
                  {member.account_type}
                </span>
              </div>

              <div>
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                  Date d&apos;Adhésion
                </span>
                <span className="font-semibold text-slate-900 text-xs mt-0.5 block">
                  {formatDateFr(member.created_at)}
                </span>
              </div>

              <div>
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                  Statut du Compte
                </span>
                <div className="mt-1 flex items-center gap-2">
                  <StatusBadge status={member.status} size="sm" />
                </div>
              </div>

              {isAdmin && (
                <div className="pt-4 border-t border-stone-200">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block mb-2">
                    Actions sur le compte
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {member.status === 'inactif' || member.status === 'suspendu' ? (
                      <button
                        onClick={() => handleToggleMemberStatus('actif')}
                        disabled={actionLoading}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-[11px] shadow-sm border border-emerald-600 transition-colors"
                      >
                        {member.status === 'suspendu' ? 'Lever la suspension' : 'Réactiver le compte'}
                      </button>
                    ) : (
                      <button
                        onClick={() => handleToggleMemberStatus('inactif')}
                        disabled={actionLoading}
                        className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 active:bg-amber-700 text-white font-bold text-[11px] shadow-sm border border-amber-500 transition-colors"
                        title="Désactiver le compte temporairement"
                      >
                        Désactiver le compte
                      </button>
                    )}
                    <button
                      onClick={handleDeleteMember}
                      disabled={actionLoading}
                      className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 active:bg-red-800 text-white font-bold text-[11px] shadow-sm border border-red-600 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                      title="Supprimer définitivement le membre et révoquer toutes ses cartes"
                    >
                      <Trash2 size={13} />
                      <span>Supprimer</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleSaveMember} className="space-y-4 text-xs">
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 uppercase mb-1">
                  Code Client *
                </label>
                <input
                  type="text"
                  required
                  value={editClientCode}
                  onChange={(e) => setEditClientCode(e.target.value)}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 text-slate-900 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 outline-none font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 uppercase mb-1">
                  Nom de famille
                </label>
                <input
                  type="text"
                  required
                  value={editLastName}
                  onChange={(e) => setEditLastName(e.target.value)}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 text-slate-900 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 uppercase mb-1">
                  Prénom
                </label>
                <input
                  type="text"
                  required
                  value={editFirstName}
                  onChange={(e) => setEditFirstName(e.target.value)}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 text-slate-900 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 uppercase mb-1">
                  Numéro de Téléphone <span className="text-slate-400 font-normal normal-case">(optionnel)</span>
                </label>
                <input
                  type="tel"
                  placeholder="Ex: +509 3712-3456"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 text-slate-900 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 uppercase mb-1">
                  Type de compte
                </label>
                <select
                  value={editAccountType}
                  onChange={(e) => setEditAccountType(e.target.value as AccountType)}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 text-slate-900 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 outline-none"
                >
                  <option value="Platinum">Platinum</option>
                  <option value="Gold">Gold</option>
                  <option value="Silver">Silver</option>
                  <option value="Bronze">Bronze</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 uppercase mb-1">
                  Date d&apos;Adhésion
                </label>
                <input
                  type="date"
                  required
                  value={editAdhesionDate}
                  onChange={(e) => setEditAdhesionDate(e.target.value)}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 text-slate-900 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
                <span className="text-[10px] text-slate-500 mt-1 block">
                  Date d&apos;inscription originale du membre (sur votre autre système).
                </span>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#16a34a] hover:bg-[#15803d] text-white rounded-xl font-semibold transition-colors disabled:opacity-60 shadow-sm"
                >
                  {savingEdit ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                  <span>Enregistrer</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsEditing(false);
                    setEditFirstName(member.first_name);
                    setEditLastName(member.last_name);
                    setEditPhone(member.phone || '');
                    setEditClientCode(member.client_code || member.member_code || '');
                    setEditAccountType(member.account_type);
                    setEditAdhesionDate(
                      member.created_at ? new Date(member.created_at).toISOString().split('T')[0] : ''
                    );
                  }}
                  className="px-3 py-2 border border-stone-300 text-slate-700 rounded-xl hover:bg-stone-100 transition-colors"
                >
                  Annuler
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Colonne 2 & 3: Carte Active et Historique des cartes */}
        <div className="lg:col-span-2 space-y-6">
          {/* Carte Actuelle */}
          <div className="bg-white rounded-2xl border border-stone-300/80 shadow-sm p-6">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2 mb-4">
              <CreditCard size={16} className="text-emerald-600" />
              Carte Officielle du Membre
            </h2>

            {activeCard ? (
              <div className="space-y-4">
                {/* MAQUETTE OFFICIELLE RÉELLE DE LA CARTE WELJ */}
                <div className="relative w-full max-w-[480px] mx-auto bg-white rounded-2xl shadow-xl border border-stone-200/90 overflow-hidden">
                  {/* Badge de statut discret en haut à droite */}
                  <div className="absolute top-3 right-3 z-10">
                    <StatusBadge status={getEffectiveCardStatus(activeCard, member)} size="sm" />
                  </div>

                  {/* En-tête officiel : Logo Welj | MEMBERSHIP + Formule */}
                  <div className="px-5 pt-4 pb-1.5 sm:px-6 sm:pt-4.5 sm:pb-2 flex items-center pr-24">
                    {/* Logo Welj Express Services (légèrement plus grand) */}
                    <div className="shrink-0">
                      <Image
                        src="/logo.png"
                        alt="Welj Express Services"
                        width={150}
                        height={60}
                        className="h-10 sm:h-11 w-auto object-contain"
                        priority
                        unoptimized
                      />
                    </div>

                    {/* Ligne de séparation verticale positionnée sur le prénom Emmanuel */}
                    <div className="w-[2.5px] h-9 sm:h-10 bg-slate-900 ml-6 sm:ml-8 mr-3.5 sm:mr-4 rounded-full shrink-0" />

                    {/* MEMBERSHIP + TYPE */}
                    <div>
                      <h3 className="text-lg sm:text-xl font-black tracking-tight text-[#0f3b75] leading-none uppercase">
                        MEMBERSHIP
                      </h3>
                      <p className="text-xs sm:text-sm font-bold text-amber-500 capitalize tracking-wide mt-1">
                        {member.account_type || 'Platinum'}
                      </p>
                    </div>
                  </div>

                  {/* Corps de la carte avec les 2 colonnes */}
                  <div className="px-5 sm:px-6 py-1.5 sm:py-2 grid grid-cols-2 gap-3 sm:gap-5 text-[#0f3b75]">
                    {/* Colonne 1 : Titulaire & Code client */}
                    <div className="space-y-2">
                      <div>
                        <span className="block text-[11px] sm:text-xs font-bold text-[#0f3b75]">
                          Member
                        </span>
                        <span className="block text-xs sm:text-sm font-bold text-slate-900 tracking-tight leading-snug">
                          {member.last_name} {member.first_name}
                        </span>
                      </div>

                      <div>
                        <span className="block text-[11px] sm:text-xs font-bold text-[#0f3b75]">
                          Code client
                        </span>
                        <span className="block text-sm sm:text-base font-bold text-slate-900 font-mono tracking-wider">
                          {member.client_code || member.member_code}
                        </span>
                      </div>
                    </div>

                    {/* Colonne 2 : Date d'adhésion & Date d'expiration */}
                    <div className="space-y-2">
                      <div>
                        <span className="block text-[11px] sm:text-xs font-bold text-[#0f3b75]">
                          Date de création
                        </span>
                        <span className="block text-xs sm:text-sm font-bold text-slate-900 font-mono tracking-tight">
                          {formatDateShortFr(activeCard.created_at)}
                        </span>
                      </div>

                      <div>
                        <span className="block text-[11px] sm:text-xs font-bold text-[#0f3b75]">
                          Date d&apos;expiration
                        </span>
                        <span className="block text-xs sm:text-sm font-bold text-slate-900 font-mono tracking-tight">
                          {formatDateShortFr(activeCard.expires_at)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* QR Code officiel centré en bas sans encadrement ni texte */}
                  {cardQrDataUrl && (
                    <div className="flex items-center justify-center pt-0.5 pb-2.5">
                      <img
                        src={cardQrDataUrl}
                        alt={`QR Code ${activeCard.card_identifier}`}
                        className="w-16 h-16 sm:w-18 sm:h-18 object-contain"
                      />
                    </div>
                  )}

                  {/* Bandeau inférieur officiel bleu marine */}
                  <div className="bg-[#123b70] py-2 sm:py-2.5 text-center px-4">
                    <p className="text-white font-black tracking-widest text-[11px] sm:text-xs uppercase">
                      PI RAPID, PI BA PRI, PI PREW
                    </p>
                  </div>
                </div>

                {/* Boutons d'action sous la carte */}
                <div className="flex flex-wrap gap-2.5 justify-center sm:justify-start pt-2">
                  <button
                    onClick={() => {
                      setActiveModalCard(activeCard);
                      setRawModalToken(null);
                      setShowQrModal(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-stone-50 text-slate-700 font-semibold text-xs transition-colors border border-stone-300 shadow-sm"
                  >
                    <QrCode size={14} className="text-emerald-600" />
                    <span>Agrandir / Télécharger le QR</span>
                  </button>

                  {isAdmin && (
                    <>
                      <button
                        onClick={() => handleRenewCard(activeCard)}
                        disabled={actionLoading || member.status !== 'actif'}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#16a34a] hover:bg-[#15803d] text-white font-semibold text-xs transition-colors shadow-sm disabled:opacity-50"
                      >
                        <RefreshCw size={14} />
                        <span>Renouveler la carte (1 an)</span>
                      </button>

                      <button
                        onClick={() => handleReplaceCard(activeCard)}
                        disabled={actionLoading || member.status !== 'actif'}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 active:bg-amber-800 text-white font-bold text-xs transition-colors shadow-sm cursor-pointer disabled:opacity-50"
                        title="Remplacement pour perte ou détérioration (garde la même date d'expiration)"
                      >
                        <RotateCcw size={14} />
                        <span>Remplacement carte</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="p-8 text-center bg-stone-50 border border-dashed border-stone-300 rounded-2xl">
                <p className="text-xs text-slate-600 mb-3">
                  Ce membre ne possède actuellement aucune carte active valide.
                </p>
                {isAdmin && (
                  <button
                    onClick={handleCreateNewCard}
                    disabled={actionLoading || member.status !== 'actif'}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#16a34a] hover:bg-[#15803d] text-white font-semibold text-xs transition-colors shadow-sm disabled:opacity-50"
                  >
                    <PlusCircle size={15} />
                    <span>Émettre une carte maintenant</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Historique complet des cartes du membre */}
          <div className="bg-white rounded-2xl border border-stone-300/80 shadow-sm p-6">
            <h2 className="text-sm font-bold text-slate-900 mb-3">
              Historique des Cartes Émises
            </h2>

            {cards.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">Aucune carte enregistrée.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-stone-100 border-b border-stone-200 text-stone-600 font-semibold uppercase text-[10px]">
                      <th className="py-2.5 px-3">Identifiant</th>
                      <th className="py-2.5 px-3">Statut</th>
                      <th className="py-2.5 px-3">Date de Création</th>
                      <th className="py-2.5 px-3">Date d&apos;Expiration</th>
                      <th className="py-2.5 px-3">Révocation / Remplacement</th>
                      {isAdmin && <th className="py-2.5 px-3 text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200 text-slate-800">
                    {cards.map((card) => (
                      <tr key={card.id} className="hover:bg-stone-50">
                        <td className="py-2.5 px-3 font-mono font-bold text-emerald-600">
                          {card.card_identifier}
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusBadge status={getEffectiveCardStatus(card, member)} size="sm" />
                        </td>
                        <td className="py-2.5 px-3 text-slate-500">
                          {formatDateFr(card.created_at)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-500">
                          {formatDateFr(card.expires_at)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-500 text-[11px]">
                          {card.revoked_at ? `Révoquée le ${formatDateFr(card.revoked_at)}` : '-'}
                          {card.renewed_from_card_id && ' (Renouvellement)'}
                        </td>
                        {isAdmin && (
                          <td className="py-2.5 px-3 text-right">
                            {card.status === 'revoquee' && (
                              <button
                                onClick={() => handleDeleteCard(card)}
                                disabled={actionLoading}
                                className="p-1.5 rounded-lg bg-red-600 hover:bg-red-700 active:bg-red-800 text-white border border-red-600 font-bold transition-colors shadow-sm cursor-pointer"
                                title="Supprimer définitivement la carte révoquée"
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Modal QR Code */}
      <QrCodeModal
        isOpen={showQrModal}
        onClose={() => setShowQrModal(false)}
        card={activeModalCard}
        member={member}
        rawToken={rawModalToken}
      />
    </div>
  );
}
