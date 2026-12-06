begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

-- All identities, reservations and deliberate failures roll back. Reuse an
-- existing application bucket without changing its ceiling or aging its holds.
create temporary table allowance_test as
 select i,gen_random_uuid() owner,gen_random_uuid() bucket,gen_random_uuid() batch,
   gen_random_uuid() conversation,gen_random_uuid() run,gen_random_uuid() executor
 from generate_series(1,3) i;
insert into auth.users(id,email) select owner,'pr03-'||owner::text||'@example.test' from allowance_test;
insert into public.profiles(user_id,display_name,consent_versions)
 select owner,'Synthetic verification',jsonb_build_object('openrouter',jsonb_build_object('accepted_version','openrouter_zdr_v2','accepted_at',clock_timestamp())) from allowance_test;
insert into public.usage_buckets(id,user_id,scope,period_start,allocated_ceiling_usd)
 select bucket,owner,'account',date_trunc('month',clock_timestamp() at time zone 'UTC')::date,0.08 from allowance_test;
insert into public.usage_buckets(id,scope,period_start,allocated_ceiling_usd)
 select gen_random_uuid(),'app',date_trunc('month',clock_timestamp() at time zone 'UTC')::date,6
 where not exists(select 1 from public.usage_buckets where scope='app' and period_start=date_trunc('month',clock_timestamp() at time zone 'UTC')::date);
create temporary table test_allowance as select jsonb_build_object(
 'status','evaluation_allowance','id','synthetic-allowance','currency','USD',
 'checkedAt',clock_timestamp()-interval '1 minute','sourceURL','https://openrouter.ai/api/v1/models/meta/muse-ember/endpoints',
 'ownerApprovalSHA256',repeat('f',64),'expiresAt',clock_timestamp()+interval '1 hour',
 'modelId','meta/muse-ember','effort','low','providerRoute','google-vertex/global',
 'inputBoundTokens',32000,'outputBoundTokens',3072,'inputBoundVerified',true,'outputLimitVerified',true,
 'reservationUSD','0.0192192','reason','unpublished_cache_write') value;
create function pg_temp.register_allowance(n integer,p_value jsonb) returns void language sql as $$
 insert into public.live_verification_allocations(id,user_id,account_bucket_id,period_start,ceiling_usd,data_revision,fixture_hash,pricing_allowance)
 select batch,owner,bucket,date_trunc('month',clock_timestamp() at time zone 'UTC')::date,0.08,0,repeat('a',64),p_value from allowance_test where i=n;
$$;
select throws_ok($q$select pg_temp.register_allowance(3,(select value||'{"ownerApprovalSHA256":null}'::jsonb from test_allowance))$q$,
 '23514',null,'null approval hash cannot pass the allowance check');
select throws_ok($q$select pg_temp.register_allowance(3,(select value||'{"unexpected":true}'::jsonb from test_allowance))$q$,
 '23514',null,'unknown allowance fields fail closed');
select throws_ok($q$select pg_temp.register_allowance(3,(select jsonb_set(value,'{expiresAt}',to_jsonb((clock_timestamp()-interval '1 hour')::text)) from test_allowance))$q$,
 'P0001','evaluation_allowance_invalid','expired allocation is rejected');
select lives_ok($q$select pg_temp.register_allowance(1,(select value from test_allowance))$q$,'matching synthetic allocation accepts the explicit exception');
select lives_ok($q$select pg_temp.register_allowance(2,null)$q$,'legacy allocations retain null allowance support');
select ok(not has_table_privilege('authenticated','public.live_verification_allocations','INSERT'),'an ordinary caller cannot register its own exception');
select ok(not has_table_privilege('service_role','public.live_verification_allocations','UPDATE'),'service cannot amend an existing allowance');
select ok(not has_table_privilege('service_role','public.live_verification_allocations','DELETE'),'service cannot discard the authorization');

insert into public.conversations(id,user_id,title) select conversation,owner,'Synthetic allowance proof' from allowance_test;
insert into public.ai_runs(id,user_id,conversation_id,client_request_id,request_hash,requested_depth,policy_version,route,consent_versions,executor_hash,max_cost_usd)
 select run,owner,conversation,gen_random_uuid(),repeat('a',64),'everyday','vulpes-run-v1',
   '{"role":"everyday","provider":"openrouter","model":"meta/muse-ember","effort":"low"}',
   p.consent_versions,encode(sha256(convert_to(executor::text,'UTF8')),'hex'),0.08
 from allowance_test t join public.profiles p on p.user_id=t.owner;
create function pg_temp.envelope(p_owner uuid,p_purpose text) returns jsonb language sql as $$
 select jsonb_build_object('id',gen_random_uuid(),'user_id',p_owner,'purpose',p_purpose,'payload_version',1,
  'encrypted_bytes','\x'||repeat('00',16),'nonce','\x'||repeat('00',12),'key_id','synthetic-allowance-proof',
  'content_hash',repeat('a',64),'encoding','identity','encryption_algorithm','aes-256-gcm','expires_at',clock_timestamp()+interval '1 hour');
$$;
create function pg_temp.prepare_allowance(n integer,p_value jsonb) returns uuid language sql as $$
 select public.prepare_step_v1(owner,run,executor,1,
  jsonb_build_object('id',gen_random_uuid(),'type','generation','provider','openrouter','model','meta/muse-ember',
   'requestedEffort','low','adapterVersion','openrouter-responses-v4','reservationUSD','0.0192192','price',p_value,
   'metadata',jsonb_build_object('endpoint','https://openrouter.ai/api/v1/responses','headers','{}'::jsonb,'redactedHeaders','[]'::jsonb)),
  pg_temp.envelope(owner,'ai_request'),null) from allowance_test where i=n;
$$;
select throws_ok($q$select pg_temp.prepare_allowance(2,(select value from test_allowance))$q$,'P0001','evaluation_allowance_denied','legacy allocation cannot borrow an allowance');
select throws_ok($q$select pg_temp.prepare_allowance(3,(select value from test_allowance))$q$,'P0001','evaluation_allowance_denied','owner without an allocation cannot use an allowance');
select throws_ok($q$select pg_temp.prepare_allowance(1,(select value||'{"effort":"medium"}' from test_allowance))$q$,'P0001','evaluation_allowance_denied','step cannot change effort');
select throws_ok($q$select pg_temp.prepare_allowance(1,(select value||'{"modelId":"other-model"}' from test_allowance))$q$,'P0001','evaluation_allowance_denied','step cannot substitute another model');
select throws_ok($q$select pg_temp.prepare_allowance(1,(select value||'{"inputBoundTokens":64000}' from test_allowance))$q$,'P0001','evaluation_allowance_denied','step cannot increase the input bound');
select throws_ok($q$select pg_temp.prepare_allowance(1,(select value||'{"ownerApprovalSHA256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}' from test_allowance))$q$,'P0001','evaluation_allowance_denied','step must match the exact owner approval');
select is((select count(*) from public.ai_steps where user_id in(select owner from allowance_test)),0::bigint,'denied steps create no captured payload or reservation');
select is((select count(*) from public.private_payloads where user_id in(select owner from allowance_test)),0::bigint,'denied steps persist no encrypted request');
select is((select count(*) from public.usage_reservations where user_id in(select owner from allowance_test)),0::bigint,'denied steps reserve no money');
update public.live_verification_allocations set pricing_allowance=jsonb_set(pricing_allowance,'{expiresAt}',to_jsonb((clock_timestamp()-interval '1 second')::text)) where user_id=(select owner from allowance_test where i=1);
select throws_ok($q$select pg_temp.prepare_allowance(1,(select pricing_allowance from public.live_verification_allocations where user_id=(select owner from allowance_test where i=1)))$q$,
 'P0001','evaluation_allowance_denied','an allocation that expires before the next request cannot dispatch');
update public.live_verification_allocations set pricing_allowance=(select value from test_allowance) where user_id=(select owner from allowance_test where i=1);
create temporary table prepared_allowance as select pg_temp.prepare_allowance(1,(select value from test_allowance)) step;
select is((select price_snapshot->>'status' from public.ai_steps where id=(select step from prepared_allowance)),'evaluation_allowance','stored snapshot honestly retains unverified pricing status');
select is((select amount_usd from public.usage_reservations where step_id=(select step from prepared_allowance)),0.0192192::numeric,'accounting reserves only the declared allowance');
select is((select public.authorize_send_v1(owner,run,executor,1,(select step from prepared_allowance),repeat('a',64)) from allowance_test where i=1),true,'captured request authorizes once');
select is((select public.authorize_send_v1(owner,run,executor,1,(select step from prepared_allowance),repeat('a',64)) from allowance_test where i=1),false,'same request cannot authorize a retry');
select lives_ok($q$select public.checkpoint_step_v1(owner,run,executor,1,(select step from prepared_allowance),pg_temp.envelope(owner,'ai_response'),null) from allowance_test where i=1$q$,'authorized response is captured');
select lives_ok($q$select public.settle_step_v1(owner,run,(select step from prepared_allowance),'{"source":"pending","expectedVersion":0,"costUSD":null}','completed') from allowance_test where i=1$q$,'missing-cost response can terminate with pending accounting');
select is((select status from public.usage_reservations where step_id=(select step from prepared_allowance)),'pending','missing reported cost retains its hold');
select throws_ok($q$select public.settle_step_v1(owner,run,(select step from prepared_allowance),'{"source":"estimated","expectedVersion":1,"costUSD":"0"}','completed') from allowance_test where i=1$q$,
 'P0001','evaluation_reported_cost_required','estimated token arithmetic cannot settle an allowance');
update public.usage_reservations set uncertain_since=clock_timestamp()-interval '25 hours' where step_id=(select step from prepared_allowance);
select throws_ok($q$select public.settle_step_v1(owner,run,(select step from prepared_allowance),'{"source":"conservative","expectedVersion":1,"costUSD":null}','completed') from allowance_test where i=1$q$,
 'P0001','evaluation_reported_cost_required','24-hour aging cannot invent a maximum charge');
select lives_ok($q$select public.reconcile_runs_v1(owner,100) from allowance_test where i=1$q$,'owned maintenance handles an aged allowance without a global failure');
select is((select status from public.usage_reservations where step_id=(select step from prepared_allowance)),'pending','owned maintenance skips the unverified hold without failing');
select lives_ok($q$select public.settle_step_v1(owner,run,(select step from prepared_allowance),jsonb_build_object('source','reported','expectedVersion',(select evidence_version from public.usage_reservations where step_id=(select step from prepared_allowance)),'costUSD','0'),'completed') from allowance_test where i=1$q$,'late reported zero is accepted with its current evidence version');
select is((select status from public.usage_reservations where step_id=(select step from prepared_allowance)),'settled','real reported zero settles the synthetic request');

-- Model-wide overrun protection is tested last and rolled back with the fixture.
truncate prepared_allowance;
insert into prepared_allowance select pg_temp.prepare_allowance(1,(select value from test_allowance));
select lives_ok($q$select public.authorize_send_v1(owner,run,executor,1,(select step from prepared_allowance),repeat('a',64)) from allowance_test where i=1$q$,'fresh second request authorizes');
select lives_ok($q$select public.checkpoint_step_v1(owner,run,executor,1,(select step from prepared_allowance),pg_temp.envelope(owner,'ai_response'),null) from allowance_test where i=1$q$,'second response is captured');
select lives_ok($q$select public.settle_step_v1(owner,run,(select step from prepared_allowance),'{"source":"reported","expectedVersion":0,"costUSD":"0.02"}','completed') from allowance_test where i=1$q$,'actual overrun is recorded rather than discarded');
select is((select cost_bound_state from public.ai_steps where id=(select step from prepared_allowance)),'exceeded','an actual charge above allowance remains recorded');
select throws_ok($q$select pg_temp.prepare_allowance(1,(select value from test_allowance))$q$,'P0001','cost_bound_exceeded','observed overrun blocks another dispatch');
select * from finish();
rollback;
