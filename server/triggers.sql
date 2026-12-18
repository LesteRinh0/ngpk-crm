
-- NGPK CRM: PostgreSQL triggers

-- Automatically record catalog changes.
CREATE OR REPLACE FUNCTION log_catalog_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_entity_type TEXT;
  v_entity_id INTEGER;
  v_event_type TEXT;
  v_details TEXT;
  v_source_url TEXT := '';
BEGIN
  v_entity_type := TG_ARGV[0];

  IF TG_OP = 'DELETE' THEN
    v_entity_id := OLD.id;
    v_event_type := 'deleted';

    IF TG_TABLE_NAME = 'cartridges' THEN
      v_details := OLD.manufacturer || ' ' || OLD.name;
    ELSIF TG_TABLE_NAME = 'printer_models' THEN
      v_details := OLD.brand || ' ' || OLD.model;
    ELSIF TG_TABLE_NAME = 'compatibility' THEN
      v_details := OLD.cartridge_id || ' → ' || OLD.printer_model_id;
    ELSE
      v_details := OLD.name;
    END IF;
  ELSE
    v_entity_id := NEW.id;
    v_event_type := CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'updated' END;

    IF TG_TABLE_NAME = 'cartridges' THEN
      v_details := NEW.manufacturer || ' ' || NEW.name;
      v_source_url := NEW.source_url;
    ELSIF TG_TABLE_NAME = 'printer_models' THEN
      v_details := NEW.brand || ' ' || NEW.model;
      v_source_url := NEW.source_url;
    ELSIF TG_TABLE_NAME = 'compatibility' THEN
      v_details := NEW.cartridge_id || ' → ' || NEW.printer_model_id;
      IF TG_OP = 'INSERT' THEN
        v_source_url := NEW.compatibility_source;
      END IF;
    ELSE
      v_details := NEW.name;
    END IF;
  END IF;

  INSERT INTO catalog_history
    (entity_type, entity_id, event_type, details, source_url)
  VALUES
    (v_entity_type, v_entity_id, v_event_type, v_details, v_source_url);

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER cartridges_catalog_change
AFTER INSERT OR UPDATE OR DELETE ON cartridges
FOR EACH ROW EXECUTE FUNCTION log_catalog_change('cartridge');

CREATE TRIGGER compatibility_catalog_change
AFTER INSERT OR UPDATE OR DELETE ON compatibility
FOR EACH ROW EXECUTE FUNCTION log_catalog_change('compatibility');

CREATE TRIGGER manufacturers_catalog_change
AFTER INSERT OR UPDATE OR DELETE ON manufacturers
FOR EACH ROW EXECUTE FUNCTION log_catalog_change('manufacturer');

CREATE TRIGGER printer_models_catalog_change
AFTER INSERT OR UPDATE OR DELETE ON printer_models
FOR EACH ROW EXECUTE FUNCTION log_catalog_change('model');


-- Automatically maintain timestamps.
CREATE OR REPLACE FUNCTION maintain_timestamps()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_at IS NULL OR NEW.created_at = '' THEN
      NEW.created_at := CURRENT_TIMESTAMP::TEXT;
    END IF;

    IF NEW.updated_at IS NULL OR NEW.updated_at = '' THEN
      NEW.updated_at := CURRENT_TIMESTAMP::TEXT;
    END IF;
  ELSE
    NEW.updated_at := CURRENT_TIMESTAMP::TEXT;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER cartridges_timestamps
BEFORE INSERT OR UPDATE ON cartridges
FOR EACH ROW EXECUTE FUNCTION maintain_timestamps();

CREATE TRIGGER compatibility_timestamps
BEFORE INSERT OR UPDATE ON compatibility
FOR EACH ROW EXECUTE FUNCTION maintain_timestamps();

CREATE TRIGGER printer_models_timestamps
BEFORE INSERT OR UPDATE ON printer_models
FOR EACH ROW EXECUTE FUNCTION maintain_timestamps();

CREATE TRIGGER printers_timestamps
BEFORE INSERT OR UPDATE ON printers
FOR EACH ROW EXECUTE FUNCTION maintain_timestamps();
