SELECT PostGIS_Version() AS version, ST_SRID(ST_GeomFromText('POINT(121 25)', 4326)) AS srid
