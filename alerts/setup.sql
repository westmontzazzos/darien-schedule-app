-- Zazzo's Alerts + Admin: one-time setup. Paste ALL of this into the Supabase SQL editor and press Run.
-- Safe to run twice (even if you ran the earlier version): it never overwrites anything.

create table if not exists push_subscriptions (
  id bigserial primary key,
  who text not null,
  role text not null default 'staff',
  position text,
  stores text not null default 'darien',
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz default now(),
  last_ok_at timestamptz
);

create table if not exists reminder_rules (
  id bigserial primary key,
  name text not null,
  store text not null default 'darien',
  kind text not null,
  at_time text not null,
  days text not null default 'Mon,Tue,Wed,Thu,Fri,Sat,Sun',
  window_minutes int not null default 180,
  repeat_minutes int not null default 15,
  max_sends int not null default 6,
  audience text not null default 'managers',
  drawers text,
  title text not null,
  message text not null,
  active boolean not null default true,
  created_at timestamptz default now()
);

create table if not exists reminder_log (
  id bigserial primary key,
  rule_id bigint not null references reminder_rules(id) on delete cascade,
  run_date date not null,
  sends int not null default 0,
  last_sent_at timestamptz,
  unique (rule_id, run_date)
);

alter table push_subscriptions add column if not exists position text;

create table if not exists staff_directory (
  id bigserial primary key,
  name text not null unique,
  stores text not null default 'darien',
  position text,
  phone text,
  active boolean not null default true,
  created_at timestamptz default now()
);

alter table staff_directory disable row level security;
alter table push_subscriptions disable row level security;
alter table reminder_rules disable row level security;
alter table reminder_log disable row level security;
grant select, insert, update, delete on push_subscriptions, reminder_rules, reminder_log, staff_directory to anon;
grant usage, select on all sequences in schema public to anon;

-- the six starter reminders (edit them any time on the Manage Alerts page)
do $$
begin
  if not exists (select 1 from reminder_rules) then
    insert into reminder_rules (name, store, kind, at_time, days, window_minutes, repeat_minutes, max_sends, audience, drawers, title, message) values
    ('Darien - count the drawers', 'darien', 'drawer_open', '09:30', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', 180, 15, 8, 'managers', 'Bar,Cashier,Safe', 'Count the drawers', 'Darien: drawers not counted yet - {missing}.'),
    ('Darien - close the drawers', 'darien', 'drawer_close', '22:45', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', 300, 15, 16, 'managers', 'Bar,Cashier,Safe', 'Close counts due', 'Darien: close count not done - {missing}.'),
    ('Darien - schedule due today', 'darien', 'schedule_week', '09:00', 'Wed', 780, 120, 7, 'managers', null, 'Schedule due today', 'Darien: next week''s schedule isn''t finished - {missing}.'),
    ('Westmont - count the drawers', 'westmont', 'drawer_open', '16:30', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', 180, 15, 8, 'managers', 'Cashier 5,Cashier 8,Bar 9,Bar 12,Manager 3,Safe', 'Westmont: count the drawers', 'Westmont: not counted yet - {missing}.'),
    ('Westmont - close the drawers', 'westmont', 'drawer_close', '23:30', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', 270, 15, 16, 'managers', 'Cashier 5,Cashier 8,Bar 9,Bar 12,Manager 3,Safe', 'Westmont: close counts due', 'Westmont: close count not done - {missing}.'),
    ('Westmont - schedule due today', 'westmont', 'schedule_week', '09:00', 'Wed', 780, 120, 7, 'managers', null, 'Westmont: schedule due today', 'Westmont: next week''s schedule isn''t finished - {missing}.');
  end if;
end $$;

notify pgrst, 'reload schema';
