ALTER TABLE platform_settings DROP CONSTRAINT platform_settings_section_check;
ALTER TABLE platform_settings ADD CONSTRAINT platform_settings_section_check CHECK (section IN ('timezone','email','social','ingress'));
