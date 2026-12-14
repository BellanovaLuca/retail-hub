-- Voci in evidenza negli obiettivi (richiesta di Alessandro del 14/12/2026).
--
-- Alcune voci contano più delle altre e vanno colorate nella tabella dell'assegnazione e nel
-- foglio di ciascuno. L'evidenza è del GRUPPO (non della voce): «META RB & OO» sta sia nel Vista
-- sia nel Sole e ogni tabella decide per sé. La cambia l'admin da «Gestisci colonne».

alter table public.kpi_set_items
  add column if not exists highlighted boolean not null default false;

comment on column public.kpi_set_items.highlighted is
  'Voce in evidenza (colorata) nella tabella dell''area e nei fogli di chi la segue.';

-- Voci indicate da Alessandro. Vista: N. WO, META RB, &TE e doppi; Sole: pezzi, doppi, META.
update public.kpi_set_items i
   set highlighted = true
  from public.kpi_sets s, public.kpi_definitions d
 where s.id = i.set_id
   and d.id = i.kpi_id
   and (
     (s.name = 'Vista' and d.code in ('WO', 'META_RB_OO', 'ETE', 'DOPPI_VISTA'))
     or (s.name = 'Sole' and d.code in ('PZ_SOLE', 'DOPPI_SOLE', 'META_RB_OO'))
   );
