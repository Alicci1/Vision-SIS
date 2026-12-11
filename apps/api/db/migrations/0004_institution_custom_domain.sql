-- An institution's optional custom domain (for example sis.example.edu), beside its subdomain slug.
-- It is a column of the global institution table, like the slug, because the address is resolved before
-- any institution is known: a table under row security could not be read at that point.
-- The resolver compares it with the request host exactly, so it is stored the way hosts are compared:
-- lowercase labels joined by dots, with no port and no trailing dot. The last label starts with a letter,
-- so an IP address is not a domain. Grants on the table are unchanged.

alter table platform.institution
  add column custom_domain text unique
    constraint institution_custom_domain_format check (
      length(custom_domain) <= 253
      and custom_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
    );
