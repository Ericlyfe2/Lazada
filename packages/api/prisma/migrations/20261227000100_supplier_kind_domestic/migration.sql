-- A supplier based in the United States. The older values stay valid for existing rows.
ALTER TYPE "SupplierKind" ADD VALUE IF NOT EXISTS 'DOMESTIC';
