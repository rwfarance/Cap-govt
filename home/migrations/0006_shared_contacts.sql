-- Backwards compatible: only adds. A Worker from before this migration keeps working.
--
-- contacts.shared: when the member agreed that the Founders may see these details. NULL means private to the member,
-- which is what every row saved before this migration stays, because its owner was told nobody else would see it.
ALTER TABLE contacts ADD COLUMN shared INTEGER;
