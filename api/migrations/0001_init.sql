-- dailies-room schema. Frame numbers are the source of truth; timecode is derived on read.
create table projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null check (length(name) between 1 and 200),
  start_timecode text not null default '01:00:00:00',
  drop_frame boolean not null default true,
  created_at timestamptz not null default now()
);
create index projects_owner on projects (owner_id, created_at desc);

create table versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects (id) on delete cascade,
  number integer not null check (number > 0),
  label text not null default '',
  streamlab_video_id uuid,
  status text not null default 'uploading'
    check (status in ('uploading', 'transcoding', 'proxying', 'ready', 'failed')),
  fps_num integer,
  fps_den integer,
  frame_count integer,
  duration_s double precision,
  width integer,
  height integer,
  error text,
  attempts integer not null default 0,
  claimed_at timestamptz,
  transcoding_since timestamptz,
  created_at timestamptz not null default now(),
  unique (project_id, number)
);
create index versions_status on versions (status);

create table share_links (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects (id) on delete cascade,
  token_hash text not null unique,
  role text not null check (role in ('viewer', 'commenter')),
  label text not null default '',
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index share_links_project on share_links (project_id);

create table comments (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null references versions (id) on delete cascade,
  parent_id uuid references comments (id) on delete cascade,
  frame integer not null check (frame >= 0),
  author_name text not null check (length(author_name) between 1 and 80),
  author_user_id uuid,
  share_link_id uuid references share_links (id) on delete set null,
  body text not null check (length(body) between 1 and 5000),
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);
create index comments_version on comments (version_id, frame, created_at);
