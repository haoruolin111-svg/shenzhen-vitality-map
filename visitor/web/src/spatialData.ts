import { Recipe, TYPES } from './model';

/** Accept a supplied Web Mercator GeoJSON while keeping MapLibre input in longitude/latitude. */
export function normalizeGeoCoordinates(geo: any) {
  if (!geo || geo.type !== 'FeatureCollection' || !Array.isArray(geo.features)) throw Error('空间边界文件不是有效的 GeoJSON FeatureCollection');
  const crs = geo.crs?.properties?.name;
  const first = geo.features[0]?.geometry?.coordinates;
  const point = (coordinates: any): number[] | undefined => typeof coordinates?.[0] === 'number' ? coordinates : coordinates?.length ? point(coordinates[0]) : undefined;
  const sample = point(first);
  if (!sample || !Number.isFinite(sample[0]) || !Number.isFinite(sample[1])) throw Error('空间边界缺少有效坐标');
  const projected = crs === 'EPSG:3857';
  if (!projected && (Math.abs(sample[0]) > 180 || Math.abs(sample[1]) > 90)) throw Error('空间边界坐标系无法识别，请使用 EPSG:4326 或 EPSG:3857');
  if (!projected) return geo;
  const radius = 6378137;
  const convert = (coordinates: any): any => typeof coordinates[0] === 'number'
    ? [coordinates[0] / radius * 180 / Math.PI, (2 * Math.atan(Math.exp(coordinates[1] / radius)) - Math.PI / 2) * 180 / Math.PI, ...coordinates.slice(2)]
    : coordinates.map(convert);
  const { crs: _crs, ...rest } = geo;
  return { ...rest, features: geo.features.map((feature: any) => ({ ...feature, geometry: { ...feature.geometry, coordinates: convert(feature.geometry.coordinates) } })) };
}

/** Use the CSV classification for both map filters and report eligibility. */
export function withPotentialClasses(geo: any, recipes: Recipe[]) {
  if (!geo || !recipes.length) return null;
  const index = new Map<string, Recipe[]>();
  recipes.forEach(row => index.set(row.Block_ID, [...(index.get(row.Block_ID) || []), row]));
  return { ...geo, features: geo.features.map((feature: any) => {
    const rows = index.get(String(feature.properties.Block_ID)) || [];
    const properties = { ...feature.properties };
    TYPES.forEach(type => { properties[`${type}型`] = rows.find(row => row.types === type)?.potential_class || '未评价'; });
    properties.__overviewPotential = rows.some(row => row.potential_class === '高潜力') ? '高潜力' : rows.some(row => ['中潜力','中等潜力'].includes(row.potential_class)) ? '中等潜力' : '低潜力';
    return { ...feature, properties };
  }) };
}
