-- Voci in evidenza: stato iniziale, valore predefinito e chi può cambiarle.

begin;

insert into auth.users (id) values
  ('00000000-0000-0000-0000-0000000007a1'),
  ('00000000-0000-0000-0000-0000000007e1');
insert into public.profiles
  (id, first_name, last_name, display_name, employee_code, role, home_zone, must_change_pin, privacy_accepted_at)
values
  ('00000000-0000-0000-0000-0000000007a1', 'Ada', 'Admin', 'Ada E', 'TST-E01', 'admin', 'vista', false, now()),
  ('00000000-0000-0000-0000-0000000007e1', 'Vera', 'Vista', 'Vera E', 'TST-E02', 'employee', 'vista', false, now());

do $$
declare
  got text;
begin
  -- Le voci indicate sono in evidenza, ciascuna nella sua tabella; le altre no.
  select string_agg(s.name || ':' || d.code, ',' order by s.name desc, i.sort_order) into got
    from public.kpi_set_items i
    join public.kpi_sets s on s.id = i.set_id
    join public.kpi_definitions d on d.id = i.kpi_id
   where i.highlighted;
  if got is distinct from
     'Vista:WO,Vista:DOPPI_VISTA,Vista:META_RB_OO,Vista:ETE,Sole:PZ_SOLE,Sole:DOPPI_SOLE,Sole:META_RB_OO'
  then
    raise exception 'FALLITO: voci in evidenza inattese: %', got;
  end if;
end;
$$;

-- Una voce nuova non è in evidenza.
insert into public.kpi_definitions (id, code, label) values
  ('00000000-0000-0000-0000-000000007b01', 'TST_EVIDENZA', 'Voce di prova');
insert into public.kpi_set_items (set_id, kpi_id, sort_order)
select s.id, '00000000-0000-0000-0000-000000007b01', 900 from public.kpi_sets s where s.name = 'Vista';
do $$
begin
  if (select highlighted from public.kpi_set_items
       where kpi_id = '00000000-0000-0000-0000-000000007b01') then
    raise exception 'FALLITO: una voce nuova nasce in evidenza';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);

-- Un dipendente la legge ma non la cambia.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007e1', true);
do $$
declare
  n int;
begin
  if not exists (select 1 from public.kpi_set_items where highlighted) then
    raise exception 'FALLITO: il dipendente non legge le voci in evidenza';
  end if;
  update public.kpi_set_items set highlighted = true
   where kpi_id = '00000000-0000-0000-0000-000000007b01';
  get diagnostics n = row_count;
  if n <> 0 then
    raise exception 'FALLITO: un dipendente ha messo in evidenza una voce';
  end if;
end;
$$;

-- L'admin sì.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007a1', true);
do $$
declare
  n int;
begin
  update public.kpi_set_items set highlighted = true
   where kpi_id = '00000000-0000-0000-0000-000000007b01';
  get diagnostics n = row_count;
  if n <> 1 then
    raise exception 'FALLITO: l''admin non riesce a mettere in evidenza una voce (% righe)', n;
  end if;
end;
$$;

rollback;
