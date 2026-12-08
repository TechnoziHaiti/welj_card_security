-- Migration pour ajouter le numéro de téléphone optionnel sur les membres
ALTER TABLE public.members ADD COLUMN IF NOT EXISTS phone TEXT;
