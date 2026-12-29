SELECT CASE WHEN EXISTS (SELECT 1 FROM tenants)
  AND NOT EXISTS (
    SELECT 1 FROM tenants t
    WHERE NOT EXISTS (
      SELECT 1 FROM tenant_admins ta
      JOIN "user" u ON u.id = ta.user_id
      JOIN actors a ON a.tenant_id = ta.tenant_id AND a.user_id = u.id
      WHERE ta.tenant_id = t.id AND ta.role = 'owner'
        AND a.kind = 'human' AND a.disabled_at IS NULL
    )
  ) THEN 'owner-usable' ELSE 'owner-unusable' END AS owner_status;
