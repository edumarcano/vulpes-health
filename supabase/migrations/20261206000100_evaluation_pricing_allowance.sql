begin;

-- A separately approved synthetic benchmark may reserve an allowance while a
-- provider's cache-write rate is unpublished. This is never a verified price.
alter table public.live_verification_allocations add column pricing_allowance jsonb;
alter table public.live_verification_allocations add constraint evaluation_pricing_allowance_shape check (
  pricing_allowance is null or coalesce((
    jsonb_typeof(pricing_allowance)='object'
    and pricing_allowance ?& array['status','id','currency','checkedAt','sourceURL','ownerApprovalSHA256','expiresAt','modelId','effort','providerRoute','inputBoundTokens','outputBoundTokens','inputBoundVerified','outputLimitVerified','reservationUSD','reason']
    and (pricing_allowance-array['status','id','currency','checkedAt','sourceURL','ownerApprovalSHA256','expiresAt','modelId','effort','providerRoute','inputBoundTokens','outputBoundTokens','inputBoundVerified','outputLimitVerified','reservationUSD','reason'])='{}'::jsonb
    and pricing_allowance->>'status'='evaluation_allowance'
    and char_length(btrim(pricing_allowance->>'id')) between 1 and 200
    and pricing_allowance->>'currency'='USD'
    and jsonb_typeof(pricing_allowance->'checkedAt')='string'
    and jsonb_typeof(pricing_allowance->'expiresAt')='string'
    and pricing_allowance->>'sourceURL'='https://openrouter.ai/api/v1/models/meta/muse-ember/endpoints'
    and pricing_allowance->>'ownerApprovalSHA256' ~ '^[0-9a-f]{64}$'
    and pricing_allowance->>'modelId'='meta/muse-ember'
    and pricing_allowance->>'effort' in ('low','medium')
    and pricing_allowance->>'providerRoute'='google-vertex/global'
    and pricing_allowance->'inputBoundTokens'='32000'::jsonb
    and pricing_allowance->'outputBoundTokens'='3072'::jsonb
    and pricing_allowance->'inputBoundVerified'='true'::jsonb
    and pricing_allowance->'outputLimitVerified'='true'::jsonb
    and pricing_allowance->'reservationUSD'='"0.0192192"'::jsonb
    and pricing_allowance->>'reason'='unpublished_cache_write'
  ),false)
);

create or replace function public.validate_live_verification_allocation_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare bucket public.usage_buckets; profile public.profiles;
begin
  select * into profile from public.profiles where user_id=new.user_id for update;
  select * into bucket from public.usage_buckets where id=new.account_bucket_id for update;
  if not found or profile.user_id is null or profile.account_state<>'active' or profile.display_name is distinct from 'Synthetic verification' or profile.data_revision<>new.data_revision
    or not exists(select 1 from auth.users where id=new.user_id and email ~ '^pr03-[0-9a-f-]{36}@example[.]test$')
    or bucket.user_id<>new.user_id or bucket.scope<>'account' or bucket.period_start<>new.period_start
    or bucket.allocated_ceiling_usd<>new.ceiling_usd or bucket.spent_usd<>0 or bucket.reserved_usd<>0
    or new.period_start<>(date_trunc('month',clock_timestamp() at time zone 'UTC'))::date
    or exists(select 1 from public.ai_runs where user_id=new.user_id)
    then raise exception 'verification_allocation_invalid'; end if;
  if new.pricing_allowance is not null and (
    not isfinite((new.pricing_allowance->>'checkedAt')::timestamptz)
    or not isfinite((new.pricing_allowance->>'expiresAt')::timestamptz)
    or (new.pricing_allowance->>'checkedAt')::timestamptz>clock_timestamp()
    or (new.pricing_allowance->>'expiresAt')::timestamptz<=clock_timestamp()
    or (new.pricing_allowance->>'expiresAt')::timestamptz<=(new.pricing_allowance->>'checkedAt')::timestamptz
    or new.ceiling_usd<(new.pricing_allowance->>'reservationUSD')::numeric
  ) then raise exception 'evaluation_allowance_invalid'; end if;
  return new;
end;
$$;

-- Preserve the original atomic budget, consent, evidence and call-limit checks.
create or replace function public.prepare_step_v1(p_owner uuid,p_run uuid,p_executor uuid,p_fence bigint,p_step jsonb,p_input jsonb,p_context jsonb default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare r public.ai_runs; s public.ai_steps; app public.usage_buckets; account public.usage_buckets; preference numeric;
  amount numeric:=(p_step->>'reservationUSD')::numeric; input_id uuid; context_id uuid; seq integer; paid boolean:=p_step->>'type'<>'tool';
begin
  r:=public.lock_run_v1(p_owner,p_run,p_executor,p_fence,true);
  if p_step->>'type' not in ('generation','decision','tool') or amount is null or amount<0 or amount in ('NaN'::numeric,'Infinity'::numeric)
    or (not paid and amount<>0) then raise exception 'invalid_step'; end if;
  if exists(select 1 from public.ai_steps where user_id=p_owner and run_id=p_run and status='started') then raise exception 'step_in_progress'; end if;
  if (select count(*) from public.ai_steps where user_id=p_owner and run_id=p_run and (step_type='tool')=(not paid)) >= (case when paid then 4 else 6 end) then raise exception 'run_call_limit'; end if;
  if paid then
    if p_step->>'provider' is distinct from r.route->>'provider' or p_step->>'model' is distinct from r.route->>'model'
      or (p_step#>>'{price,status}' is distinct from 'verified' and p_step#>>'{price,status}' is distinct from 'evaluation_allowance') or p_step#>>'{price,currency}' is distinct from 'USD'
      or p_step#>>'{price,outputLimitVerified}' is distinct from 'true' or p_step#>>'{price,inputBoundVerified}' is distinct from 'true'
      or (select consent_versions#>>array[p_step->>'provider','accepted_version'] from public.profiles where user_id=p_owner)
        is distinct from r.consent_versions#>>array[p_step->>'provider','accepted_version']
      or (select consent_versions#>>array[p_step->>'provider','accepted_at'] from public.profiles where user_id=p_owner) is null
      then raise exception 'run_policy_denied'; end if;
    if exists(select 1 from public.ai_steps where provider=p_step->>'provider' and model_id=p_step->>'model' and cost_bound_state='exceeded') then raise exception 'cost_bound_exceeded'; end if;
    select * into app from public.usage_buckets where scope='app' and period_start=r.accounting_period for update;
    if not found then raise exception 'budget_unconfigured'; end if;
    select * into account from public.usage_buckets where user_id=p_owner and scope='account' and period_start=r.accounting_period for update;
    if not found then raise exception 'budget_unconfigured'; end if;
    -- Only an immutable synthetic allocation may authorize an unverified-price allowance.
    if p_step#>>'{price,status}'='evaluation_allowance' and (
      p_step->>'type'<>'generation' or p_step->>'provider'<>'openrouter'
      or p_step->>'model' is distinct from p_step#>>'{price,modelId}'
      or p_step->>'requestedEffort' is distinct from p_step#>>'{price,effort}'
      or r.route->>'effort' is distinct from p_step#>>'{price,effort}'
      or amount is distinct from (p_step#>>'{price,reservationUSD}')::numeric
      or not exists(select 1 from public.live_verification_allocations a
        where a.user_id=p_owner and a.account_bucket_id=account.id and a.period_start=r.accounting_period
          and a.pricing_allowance=p_step->'price'
          and (a.pricing_allowance->>'checkedAt')::timestamptz<=clock_timestamp()
          and (a.pricing_allowance->>'expiresAt')::timestamptz>clock_timestamp())
    ) then raise exception 'evaluation_allowance_denied'; end if;
    select monthly_preference_usd into preference from public.profiles where user_id=p_owner;
    if app.spent_usd+app.reserved_usd+amount>app.allocated_ceiling_usd
      or account.spent_usd+account.reserved_usd+amount>least(account.allocated_ceiling_usd,coalesce(account.lower_preference_usd,account.allocated_ceiling_usd),coalesce(preference,account.allocated_ceiling_usd))
      or amount+coalesce((select sum(case when status='settled' then known_cost_usd else amount_usd end) from public.usage_reservations where user_id=p_owner and run_id=p_run),0)>r.max_cost_usd then raise exception 'budget_exhausted'; end if;
  end if;
  input_id:=public.store_run_envelope_v1(p_owner,p_input,case when paid then 'ai_request' else 'tool_input' end);
  if p_context is not null then context_id:=public.store_run_envelope_v1(p_owner,p_context,'provider_state'); end if;
  select coalesce(max(sequence),0)+1 into seq from public.ai_steps where user_id=p_owner and run_id=p_run;
  insert into public.ai_steps(id,user_id,run_id,sequence,step_type,status,dispatch_state,provider,model_id,adapter_version,requested_effort,effective_effort,tool_name,
    input_payload_id,context_payload_id,request_body_hash,request_metadata,price_snapshot)
  values((p_step->>'id')::uuid,p_owner,p_run,seq,p_step->>'type','started',case when paid then 'prepared' else 'not_applicable' end,
    p_step->>'provider',p_step->>'model',p_step->>'adapterVersion',p_step->>'requestedEffort',p_step->>'effectiveEffort',p_step->>'toolName',
    input_id,context_id,p_input->>'content_hash',coalesce(p_step->'metadata','{}'),case when paid then p_step->'price' else null end) returning * into s;
  if paid then
    update public.usage_buckets set reserved_usd=reserved_usd+amount where id in (app.id,account.id);
    insert into public.usage_reservations(user_id,run_id,step_id,period_start,account_bucket_id,app_bucket_id,amount_usd)
      values(p_owner,p_run,s.id,r.accounting_period,account.id,app.id,amount);
  end if;
  update public.ai_runs set status='running',started_at=coalesce(started_at,clock_timestamp()),trace_state='available',
    input_tokens=case when paid then null else input_tokens end,output_tokens=case when paid then null else output_tokens end where user_id=p_owner and id=p_run;
  return s.id;
end;
$$;

-- Preserve completion metadata and real overruns; never manufacture a charge
-- from this allowance after 24 hours or from an estimated token calculation.
create or replace function public.settle_step_v1(p_owner uuid,p_run uuid,p_step uuid,p_evidence jsonb,p_status text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r public.ai_runs; s public.ai_steps; v public.usage_reservations; amount numeric; delta numeric; next_hash text; trace_failed boolean:=coalesce((p_evidence->>'traceIncomplete')::boolean,false);
  source text:=p_evidence->>'source'; now_at timestamptz:=clock_timestamp();
begin
  r:=public.lock_run_v1(p_owner,p_run);
  select * into s from public.ai_steps where user_id=p_owner and run_id=p_run and id=p_step for update;
  if not found or p_status not in ('completed','failed','cancelled','interrupted') or source not in ('reported','estimated','conservative','not_sent','pending') then raise exception 'invalid_settlement'; end if;
  if s.price_snapshot->>'status'='evaluation_allowance' and source in ('estimated','conservative')
    then raise exception 'evaluation_reported_cost_required'; end if;
  if s.status<>'started' then p_status:=s.status; end if;
  if s.step_type='tool' then
    if source<>'not_sent' then raise exception 'invalid_settlement'; end if;
    update public.ai_steps set status=p_status,finished_at=coalesce(finished_at,now_at),cost_usd=0,cost_status='reported' where id=s.id;
    return public.run_summary_v1(p_owner,p_run);
  end if;
  -- Bucket lock order is identical to reservation, even for late corrections.
  perform 1 from public.usage_buckets where id=(select app_bucket_id from public.usage_reservations where user_id=p_owner and step_id=p_step) for update;
  perform 1 from public.usage_buckets where id=(select account_bucket_id from public.usage_reservations where user_id=p_owner and step_id=p_step) for update;
  select * into v from public.usage_reservations where user_id=p_owner and step_id=p_step for update;
  if not found then raise exception 'invalid_settlement'; end if;
  next_hash:=encode(sha256(convert_to((p_evidence-array['expectedVersion','usagePayload','executor','fence'])::text,'UTF8')),'hex');
  if v.evidence_hash=next_hash then return public.run_summary_v1(p_owner,p_run); end if;
  if (p_evidence->>'expectedVersion')::integer is distinct from v.evidence_version then raise exception 'settlement_conflict'; end if;
  if (p_evidence ? 'usagePayload' or p_evidence ? 'completion') and r.status in ('admitted','running') and r.trace_content_removed_at is null then
    begin
      if p_evidence ? 'usagePayload' then
        perform public.record_step_usage_v1(p_owner,p_run,(p_evidence->>'executor')::uuid,(p_evidence->>'fence')::bigint,p_step,p_evidence->'usage',p_evidence->'usagePayload');
      end if;
      if p_evidence ? 'completion' then
        perform public.record_step_completion_v1(p_owner,p_run,(p_evidence->>'executor')::uuid,(p_evidence->>'fence')::bigint,p_step,p_evidence->'completion');
      end if;
    exception when others then trace_failed:=true;
    end;
  end if;
  if trace_failed and s.status='started' then p_status:='failed'; end if;
  if source='not_sent' and s.dispatch_state<>'prepared' then raise exception 'invalid_settlement'; end if;
  if source in ('reported','estimated','pending') and s.dispatch_state='prepared' then raise exception 'invalid_settlement'; end if;
  if source='conservative' and (v.uncertain_since is null or v.uncertain_since+interval '24 hours'>now_at) then raise exception 'settlement_not_due'; end if;
  if source='pending' then
    if v.status='settled' then raise exception 'settlement_conflict'; end if;
    update public.usage_reservations set status='pending',uncertain_since=coalesce(uncertain_since,now_at),evidence_version=evidence_version+1,evidence_hash=next_hash where id=v.id;
  else
    amount:=case when source='not_sent' then 0 when source='conservative' then v.amount_usd else (p_evidence->>'costUSD')::numeric end;
    if amount is null or amount<0 or amount in ('NaN'::numeric,'Infinity'::numeric) then raise exception 'invalid_settlement'; end if;
    if v.status='settled' and source in ('conservative','not_sent') then raise exception 'settlement_conflict'; end if;
    delta:=amount-case when v.status='settled' then v.known_cost_usd else 0 end;
    update public.usage_buckets set spent_usd=spent_usd+delta,reserved_usd=reserved_usd-case when v.status='settled' then 0 else v.amount_usd end where id in(v.app_bucket_id,v.account_bucket_id);
    update public.usage_reservations set status='settled',known_cost_usd=amount,unknown_cost=source='conservative',settled_at=coalesce(settled_at,now_at),
      evidence_version=evidence_version+1,evidence_hash=next_hash where id=v.id;
  end if;
  update public.ai_steps set status=p_status,finished_at=coalesce(finished_at,now_at),
    dispatch_state=case when source='not_sent' then dispatch_state else 'finished' end,
    cost_usd=case when source='pending' then null else amount end,cost_status=case when source='not_sent' then 'reported' else source end,
    cost_bound_state=case when amount>v.amount_usd then 'exceeded' else cost_bound_state end where id=s.id;
  update public.ai_runs set cost_usd=(public.run_summary_v1(p_owner,p_run)->>'costUSD')::numeric,
    cost_status=public.run_summary_v1(p_owner,p_run)->>'costStatus',
    trace_state=case when trace_failed and trace_state<>'removed' then 'incomplete' else trace_state end
    where user_id=p_owner and id=p_run;
  return public.run_summary_v1(p_owner,p_run);
end;
$$;

create or replace function public.reconcile_runs_v1(p_owner uuid default null,p_batch_size integer default 100) returns jsonb
language plpgsql security definer set search_path='' as $$
declare owner_row record; target_run_id uuid; r public.ai_runs; s record; reservation_row public.usage_reservations;
  work integer:=0; interrupted integer:=0; conservative integer:=0; removed integer:=0;
begin
  if p_batch_size is null or p_batch_size not between 1 and 100 then raise exception 'invalid_batch_size'; end if;
  for owner_row in select p.user_id from public.profiles p where (p_owner is null or p.user_id=p_owner) and exists(
    select 1 from public.ai_runs a where a.user_id=p.user_id and
      ((a.status in ('admitted','running','cancellation_requested') and least(a.deadline_at,a.lease_expires_at)<=clock_timestamp())
        or a.expires_at<=clock_timestamp()
        or exists(select 1 from public.usage_reservations v where v.user_id=a.user_id and v.run_id=a.id and v.status='pending' and v.uncertain_since+interval '24 hours'<=clock_timestamp())))
    order by p.user_id limit p_batch_size for update of p skip locked loop
    for target_run_id in select a.id from public.ai_runs a where a.user_id=owner_row.user_id and
      ((a.status in ('admitted','running','cancellation_requested') and least(a.deadline_at,a.lease_expires_at)<=clock_timestamp())
        or a.expires_at<=clock_timestamp()
        or exists(select 1 from public.usage_reservations v where v.user_id=a.user_id and v.run_id=a.id and v.status='pending' and v.uncertain_since+interval '24 hours'<=clock_timestamp()))
      order by a.admitted_at,a.id limit p_batch_size-work loop
      r:=public.lock_run_v1(owner_row.user_id,target_run_id);
      if r.status in ('admitted','running','cancellation_requested') and least(r.deadline_at,r.lease_expires_at)<=clock_timestamp() then
        for s in select id,step_type,dispatch_state from public.ai_steps where user_id=r.user_id and run_id=r.id and status='started' order by sequence loop
          select * into reservation_row from public.usage_reservations where user_id=r.user_id and step_id=s.id;
          perform public.settle_step_v1(r.user_id,r.id,s.id,jsonb_build_object('expectedVersion',coalesce(reservation_row.evidence_version,0),
            'source',case when s.step_type='tool' or s.dispatch_state='prepared' then 'not_sent' else 'pending' end,'costUSD',null),'interrupted');
          update public.usage_reservations set uncertain_since=least(coalesce(uncertain_since,clock_timestamp()),least(r.deadline_at,r.lease_expires_at))
            where user_id=r.user_id and step_id=s.id and status='pending';
        end loop;
        update public.ai_runs set status='interrupted',finished_at=clock_timestamp(),fence=fence+1,
          trace_state=case when trace_state='available' then 'incomplete' else trace_state end where id=r.id;
        update public.messages set status='interrupted' where user_id=r.user_id and run_id=r.id and role='assistant' and status='streaming';
        interrupted:=interrupted+1;
      end if;
      for reservation_row in select * from public.usage_reservations v where user_id=r.user_id and run_id=r.id and status='pending' and uncertain_since+interval '24 hours'<=clock_timestamp() and not exists(select 1 from public.ai_steps x where x.id=v.step_id and x.user_id=v.user_id and x.price_snapshot->>'status'='evaluation_allowance') order by id loop
        perform public.settle_step_v1(r.user_id,r.id,reservation_row.step_id,jsonb_build_object('expectedVersion',reservation_row.evidence_version,'source','conservative','costUSD',null),'interrupted');
        conservative:=conservative+1;
      end loop;
      if r.expires_at<=clock_timestamp() and not exists(select 1 from public.usage_reservations where user_id=r.user_id and run_id=r.id and status<>'settled')
        and exists(select 1 from public.ai_runs where id=r.id and status in ('completed','failed','cancelled','interrupted')) then
        -- Core transcript and proposal history outlive safe execution metadata.
        update public.messages set run_id=null where user_id=r.user_id and run_id=r.id;
        update public.action_proposals set source_run_id=null where user_id=r.user_id and source_run_id=r.id;
        delete from public.private_payloads where user_id=r.user_id and id in(
          select input_payload_id from public.ai_steps where user_id=r.user_id and run_id=r.id union
          select output_payload_id from public.ai_steps where user_id=r.user_id and run_id=r.id union
          select context_payload_id from public.ai_steps where user_id=r.user_id and run_id=r.id union
          select continuation_payload_id from public.ai_steps where user_id=r.user_id and run_id=r.id union
          select usage_payload_id from public.ai_steps where user_id=r.user_id and run_id=r.id);
        delete from public.usage_reservations where user_id=r.user_id and run_id=r.id;
        delete from public.ai_steps where user_id=r.user_id and run_id=r.id;
        delete from public.ai_runs where user_id=r.user_id and id=r.id;
        removed:=removed+1;
      end if;
      work:=work+1;exit when work>=p_batch_size;
    end loop;
    exit when work>=p_batch_size;
  end loop;
  return jsonb_build_object('workCount',work,'interrupted',interrupted,'conservative',conservative,'runsRemoved',removed);
end;
$$;

create or replace function public.continue_account_deletion_v1(p_owner uuid,p_batch_size integer default 100) returns jsonb language plpgsql security definer set search_path='' as $$
declare receipt public.account_deletion_receipts; table_name text; affected integer; r public.ai_runs; s public.ai_steps; reservation public.usage_reservations; target_run uuid;
begin
 if p_batch_size is null or p_batch_size not between 1 and 100 then raise exception 'invalid_batch_size'; end if;
 perform 1 from public.profiles where user_id=p_owner for update;
 select * into receipt from public.account_deletion_receipts where user_id=p_owner for update;
 if not found then raise exception 'deletion_not_found'; end if;
 if receipt.phase='fenced' then
   for table_name in select unnest(array['private_payloads','messages']) loop
    execute format('delete from public.%I where user_id=$1 and id in(select id from public.%I where user_id=$1 order by id limit $2)',table_name,table_name) using p_owner,p_batch_size;
    get diagnostics affected=row_count; exit when affected>0;
   end loop;
   if affected=0 then
   -- Transcripts no longer reference the composite run/conversation key.
   with candidates as(select id from public.ai_runs where user_id=p_owner and trace_content_removed_at is null order by id limit p_batch_size)
    update public.ai_runs set trace_content_removed_at=clock_timestamp(),conversation_id=null,consent_versions='{}',route_history='[]' where user_id=p_owner and id in(select id from candidates);
   get diagnostics affected=row_count;
   end if;
   if affected=0 then
    with candidates as(select id from public.ai_steps where user_id=p_owner and (raw_usage is not null or source_references<>'[]'::jsonb or request_metadata<>'{}'::jsonb) order by id limit p_batch_size)
     update public.ai_steps set raw_usage=null,source_references='[]',request_metadata='{}' where user_id=p_owner and id in(select id from candidates);
    get diagnostics affected=row_count;
   end if;

   if affected=0 then
    -- Archive before membership removal; clear the proposal cycle before deleting parents.
    with candidates as(select id from public.goal_groups where user_id=p_owner and (state<>'archived' or current_approval_id is not null) order by id limit p_batch_size)
     update public.goal_groups set state='archived',current_approval_id=null where user_id=p_owner and id in(select id from candidates);
    get diagnostics affected=row_count;
   end if;
   if affected=0 then
    delete from public.goal_group_members where user_id=p_owner and id in(select id from public.goal_group_members where user_id=p_owner order by id limit p_batch_size);
    get diagnostics affected=row_count;
   end if;
   if affected=0 then
    -- Break the approved-history cycle in bounded groups before leaf-first revision removal.
    with candidates as(select id from public.goals where user_id=p_owner and current_revision_id is not null order by id limit p_batch_size)
     update public.goals set state='draft',current_revision_id=null where user_id=p_owner and id in(select id from candidates);
    get diagnostics affected=row_count;
   end if;
   if affected=0 then
    with candidates as(select g.id from public.goal_revisions g where g.user_id=p_owner and not exists(select 1 from public.goal_revisions n where n.user_id=p_owner and n.previous_revision_id=g.id) order by g.id limit p_batch_size)
     delete from public.goal_revisions where user_id=p_owner and id in(select id from candidates);
    get diagnostics affected=row_count;
   end if;
   if affected=0 then
    for table_name in select unnest(array['private_payloads','messages','action_proposals','goal_groups','goals','measurements','weigh_in_events','import_batches','data_sources','conversations','audit_events']) loop
     execute format('delete from public.%I where user_id=$1 and id in(select id from public.%I where user_id=$1 order by id limit $2)',table_name,table_name) using p_owner,p_batch_size;
     get diagnostics affected=row_count;
     exit when affected>0;
    end loop;
   end if;
   if affected=0 then
    update public.profiles set display_name=null,timezone='UTC',units='metric',preferences='{}',consent_versions='{}' where user_id=p_owner;
    update public.account_deletion_receipts set phase='private_content_purged',updated_at=clock_timestamp() where user_id=p_owner;
   end if;
 elsif receipt.phase='private_content_purged' then
   update public.account_deletion_receipts set phase='awaiting_settlement',updated_at=clock_timestamp() where user_id=p_owner;
 elsif receipt.phase='awaiting_settlement' then
   -- Sent requests keep their original-month hold; no content can be restored by settlement.
   for target_run in select id from public.ai_runs where user_id=p_owner and (status in ('admitted','running','cancellation_requested') or exists(select 1 from public.usage_reservations v where v.user_id=p_owner and v.run_id=ai_runs.id and (v.status='reserved' or v.status='pending' and v.uncertain_since+interval '24 hours'<=clock_timestamp()))) order by id limit p_batch_size loop
    r:=public.lock_run_v1(p_owner,target_run);
    for s in select * from public.ai_steps where user_id=p_owner and run_id=r.id order by sequence loop
     select * into reservation from public.usage_reservations where user_id=p_owner and step_id=s.id;
     if s.step_type='tool' and s.status='started' then
      perform public.settle_step_v1(p_owner,r.id,s.id,'{"source":"not_sent","expectedVersion":0,"costUSD":"0"}','interrupted');
     elsif reservation.id is not null and reservation.status<>'settled' then
      if reservation.status='reserved' then
       perform public.settle_step_v1(p_owner,r.id,s.id,jsonb_build_object('source',case when s.dispatch_state='prepared' then 'not_sent' else 'pending' end,'expectedVersion',reservation.evidence_version,'costUSD','0'),'interrupted');
      elsif reservation.uncertain_since+interval '24 hours'<=clock_timestamp() and s.price_snapshot->>'status' is distinct from 'evaluation_allowance' then
       perform public.settle_step_v1(p_owner,r.id,s.id,jsonb_build_object('source','conservative','expectedVersion',reservation.evidence_version,'costUSD',null),'interrupted');
      end if;
     end if;
    end loop;
    update public.ai_runs set status='interrupted',finished_at=coalesce(finished_at,clock_timestamp()),fence=fence+1 where id=r.id and status in ('admitted','running','cancellation_requested');
   end loop;
   if exists(select 1 from public.usage_reservations where user_id=p_owner and status<>'settled') then
    update public.account_deletion_receipts set outcome='waiting_for_accounting',updated_at=clock_timestamp() where user_id=p_owner;
   else
    update public.account_deletion_receipts set outcome='in_progress',updated_at=clock_timestamp() where user_id=p_owner;
    for table_name in select unnest(array['live_verification_allocations','usage_reservations','ai_steps','ai_runs','audit_events','usage_buckets']) loop
     execute format('delete from public.%I where user_id=$1 and id in(select id from public.%I where user_id=$1 order by id limit $2)',table_name,table_name) using p_owner,p_batch_size;
     get diagnostics affected=row_count; exit when affected>0;
    end loop;
    if affected=0 then update public.account_deletion_receipts set phase='app_data_purged',outcome='in_progress',updated_at=clock_timestamp() where user_id=p_owner; end if;
   end if;
 elsif receipt.phase='app_data_purged' then
   delete from public.profiles where user_id=p_owner;
   update public.account_deletion_receipts set phase='auth_removal_pending',updated_at=clock_timestamp() where user_id=p_owner;
 end if;
 update public.profiles set deletion_progress=jsonb_build_object('schema_version',1,'phase',(select phase from public.account_deletion_receipts where user_id=p_owner)) where user_id=p_owner;
 return public.account_status_v1(p_owner);
end;
$$;

notify pgrst,'reload schema';
commit;
