-- The first migration limits how many names a story lists, but not how long each one is.
-- Without this, one account could fill the database through the Data API.
alter table public.archive_stories
  add constraint archive_stories_people_length
    check (octet_length(array_to_string(people, ',')) <= 6000),
  add constraint archive_stories_places_length
    check (octet_length(array_to_string(places, ',')) <= 6000);
