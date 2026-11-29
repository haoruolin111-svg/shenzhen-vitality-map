import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { LocateFixed, Layers, MapPin, Plus, Minus, Scan } from 'lucide-react';
import { COLORS, TYPES } from './model';

type Props = { data: any; selected: string; onSelect: (id: string) => void; target: string; selectionOnly?: boolean; highPotentialType?: string; onFilterChange?: (type: string) => void; eligibleOnly?: boolean; assessmentMode?: boolean };
const ASSESSMENT_COLORS = ['#2563eb', '#f97316', '#7c3aed', '#0891b2'];
const ASSESSMENT_GRADES = [
  { label: '高潜力', values: ['高潜力'], opacity: 0.85 },
  { label: '中潜力', values: ['中潜力', '中等潜力'], opacity: 0.5 },
  { label: '低潜力', values: ['低潜力'], opacity: 0.22 },
];
const assessedClasses = ASSESSMENT_GRADES.flatMap(grade => grade.values);
const MAP_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    basemap: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    },
  },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#eef2f7' } },
    { id: 'basemap', type: 'raster', source: 'basemap', paint: { 'raster-saturation': -0.65, 'raster-opacity': 0.8 } },
  ],
};

export default function SpatialMap({ data, selected, onSelect, target, selectionOnly=false, highPotentialType='', onFilterChange, eligibleOnly=false, assessmentMode=false }: Props) {
  const root = useRef<HTMLDivElement>(null), instance = useRef<maplibregl.Map | null>(null);
  const callback = useRef(onSelect); callback.current = onSelect;
  const [ready, setReady] = useState(false), [visibleCount, setVisibleCount] = useState(0);
  const fullBounds = () => {
    const bounds = new maplibregl.LngLatBounds();
    data?.features.forEach((f: any) => {
      const polygons = f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates];
      polygons.forEach((polygon: number[][][]) => polygon[0].forEach(p => bounds.extend(p as [number,number])));
    });
    return bounds;
  };
  const overview = () => { if (data && instance.current) instance.current.fitBounds(fullBounds(), { padding: 45, duration: 600 }); };

  useEffect(() => {
    if (!data || !root.current) return;
    setReady(false);
    const m = new maplibregl.Map({ container: root.current, bounds: fullBounds(), fitBoundsOptions: { padding: 45 }, attributionControl: false,
      style: MAP_STYLE
    });
    instance.current = m;
    const resizeObserver = new ResizeObserver(() => m.resize());
    resizeObserver.observe(root.current);
    m.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
    // Add local boundaries as soon as the style is ready, independently of online tiles.
    m.on('style.load', () => {
      m.addSource('blocks', { type: 'geojson', data });
      m.addLayer({ id: 'blocks-fill', type: 'fill', source: 'blocks', paint: { 'fill-color': '#687ae3', 'fill-opacity': 0.55 } });
      m.addLayer({ id: 'blocks-line', type: 'line', source: 'blocks', paint: { 'line-color': '#ffffff', 'line-width': 0.8 } });
      m.addLayer({ id: 'selected', type: 'line', source: 'blocks', filter: ['==', ['get', 'Block_ID'], Number(selected || -1)], paint: { 'line-color': '#354bcf', 'line-width': 3 } });
      m.on('click', 'blocks-fill', e => { const id = e.features?.[0]?.properties?.Block_ID; if (id != null) callback.current(String(id)); });
      m.on('mouseenter', 'blocks-fill', () => m.getCanvas().style.cursor = 'pointer');
      m.on('mouseleave', 'blocks-fill', () => m.getCanvas().style.cursor = '');
      m.on('idle', () => setVisibleCount(new Set(m.queryRenderedFeatures({ layers: ['blocks-fill'] }).map(f => String(f.properties.Block_ID))).size));
      setReady(true);
    });
    return () => { resizeObserver.disconnect(); m.remove(); instance.current = null; };
  }, [data]);

  useEffect(() => {
    const m = instance.current;
    if (!m || !ready) return;
    // 地图筛选与报告共用 CSV 中的潜力等级。
    const assessmentField = highPotentialType ? `${highPotentialType}型` : '__overviewPotential';
    const highFilter: maplibregl.FilterSpecification | null = assessmentMode
      ? highPotentialType ? ['in', ['get', assessmentField], ['literal', assessedClasses]] : null
      : selectionOnly && highPotentialType ? ['==', ['get', `${highPotentialType}型`], '高潜力'] : eligibleOnly ? ['==', ['get', '__overviewPotential'], '高潜力'] : null;
    m.setFilter('blocks-fill', highFilter);
    m.setFilter('blocks-line', highFilter);
    const objectFilter: maplibregl.FilterSpecification = ['==', ['get', 'Block_ID'], Number(selected || -1)];
    m.setFilter('selected', highFilter ? ['all', objectFilter, highFilter] : objectFilter);
    m.setPaintProperty('blocks-fill', 'fill-color', assessmentMode ? highPotentialType ? ASSESSMENT_COLORS[TYPES.indexOf(highPotentialType)] : '#7a9ee6' : selectionOnly && highPotentialType ? COLORS[TYPES.indexOf(highPotentialType)] : eligibleOnly ? '#5570d9' : ['match', ['get', selectionOnly ? '__overviewPotential' : `${target}型`], '高潜力', '#5a70dd', '中等潜力', '#96a7ec', '低潜力', '#d1d8ec', '#d1d8ec']);
    m.setPaintProperty('blocks-fill', 'fill-opacity', assessmentMode && highPotentialType ? ['match', ['get', assessmentField], ...ASSESSMENT_GRADES.flatMap(grade => [grade.values, grade.opacity]), 0.22] : assessmentMode ? 0.57 : selectionOnly && highPotentialType || eligibleOnly ? 0.8 : 0.55);
    m.setPaintProperty('blocks-line', 'line-color', assessmentMode ? '#355485' : selectionOnly && highPotentialType ? COLORS[TYPES.indexOf(highPotentialType)] : eligibleOnly ? '#5570d9' : '#ffffff');
    m.setPaintProperty('blocks-line', 'line-opacity', assessmentMode && highPotentialType ? ['match', ['get', assessmentField], ['高潜力'], 0.9, ['中潜力','中等潜力'], 0.55, 0.25] : 1);
    m.setPaintProperty('blocks-line', 'line-width', assessmentMode ? ['interpolate', ['linear'], ['zoom'], 7, 0.35, 12, 0.85, 16, 1.25] : selectionOnly && highPotentialType || eligibleOnly ? 0.6 : ['interpolate', ['linear'], ['zoom'], 7, 0.15, 12, 0.5, 16, 1]);
  }, [ready, selected, target, selectionOnly, highPotentialType, eligibleOnly, assessmentMode]);
  const locate = () => {
    const f = data?.features.find((x: any) => String(x.properties.Block_ID) === selected);
    if (!f || !instance.current) return;
    const coordinates = f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates.flat(2) : f.geometry.coordinates.flat();
    const bounds = new maplibregl.LngLatBounds(); coordinates.forEach((p: any) => bounds.extend(p));
    instance.current.fitBounds(bounds, { padding: 80, maxZoom: 15, duration: 600 });
  };
  useEffect(() => { if (ready && selectionOnly && selected) locate(); }, [ready, selectionOnly, selected]);
  const counts = TYPES.map(t => data?.features.filter((f: any) => assessmentMode ? assessedClasses.includes(f.properties[`${t}型`]) : f.properties[`${t}型`] === '高潜力').length || 0);
  const selectedFeature = data?.features.find((f: any) => String(f.properties.Block_ID) === selected);
  const selectedHidden = !!(selected && (assessmentMode ? highPotentialType && !assessedClasses.includes(selectedFeature?.properties[`${highPotentialType}型`]) : (highPotentialType && selectedFeature?.properties[`${highPotentialType}型`] !== '高潜力') || (eligibleOnly && selectedFeature?.properties.__overviewPotential !== '高潜力')));
  const eligibleCount = data?.features.filter((f: any) => f.properties.__overviewPotential === '高潜力').length || 0;
  return <div className={`map-wrap ${assessmentMode?'assessment-map':''}`}><div ref={root} className="map-canvas"/>
    {!assessmentMode&&<div className="map-overlay map-caption"><span className="map-icon"><Layers size={17}/></span><div><b>深圳街坊活力地图</b><small>{eligibleOnly?`${eligibleCount} 个高潜力街坊`:`${data?.features.length.toLocaleString() || '—'} 个空间单元 · 已有活力评价`}</small><small>当前视野显示 {visibleCount.toLocaleString()} 个街坊</small></div></div>}
    {assessmentMode&&onFilterChange&&<div className="map-filter-tabs" role="group" aria-label="地图潜力类型筛选"><button className={!highPotentialType?'active':''} onClick={()=>{onFilterChange('');overview();}}>全部 ({data?.features.length||0})</button>{TYPES.map((t,i)=><button key={t} className={highPotentialType===t?'active':''} onClick={()=>{onFilterChange(t);overview();}}><i style={{background:ASSESSMENT_COLORS[i]}}/>{t}型 ({counts[i]})</button>)}</div>}
    {!assessmentMode&&onFilterChange && <label className="map-overlay potential-map-filter"><span>潜力类型筛选</span><select aria-label="地图潜力类型筛选" value={highPotentialType} onChange={e => { onFilterChange(e.target.value); overview(); }}><option value="">{eligibleOnly?`全部高潜力街坊（${eligibleCount}）`:'全部街坊 · 总览地图'}</option>{TYPES.map((t,i) => <option key={t} value={t}>{t} · 高潜力（{counts[i]}）</option>)}</select><small>{highPotentialType ? `显示 ${counts[TYPES.indexOf(highPotentialType)]} 个高潜力街坊` : eligibleOnly?'仅显示至少一类高潜力的街坊':'总览颜色取四类评价中的最高潜力等级'}</small></label>}
    <div className="map-tools"><button title="放大地图" onClick={() => instance.current?.zoomIn()}><Plus size={18}/></button><button title="缩小地图" onClick={() => instance.current?.zoomOut()}><Minus size={18}/></button><button title="定位当前街坊" onClick={locate}><LocateFixed size={18}/></button><button title="查看深圳总览" onClick={overview}><Scan size={17}/></button></div>
    <button className="map-overlay map-current" onClick={locate} disabled={!selected}><MapPin size={15}/> {selected ? `当前选中 · Block ${selected}` : '点击地图选择街坊'}{selected && <span>{selectedHidden ? '不在当前筛选中' : '定位'}</span>}</button>
    {assessmentMode&&highPotentialType&&<div className="map-overlay assessment-map-legend" aria-label={`${highPotentialType}型潜力图例`}><b>{highPotentialType}型</b>{ASSESSMENT_GRADES.map(grade=><span key={grade.label}><i style={{background:ASSESSMENT_COLORS[TYPES.indexOf(highPotentialType)],opacity:grade.opacity}}/>{grade.label}<small>{data?.features.filter((f:any)=>grade.values.includes(f.properties[`${highPotentialType}型`])).length||0}</small></span>)}</div>}
    {!assessmentMode&&<div className="map-overlay map-legend"><b>{selectionOnly ? highPotentialType ? `${highPotentialType} · 高潜力` : eligibleOnly?'可研判的高潜力街坊':'街坊最高潜力等级' : `${TYPES.includes(target) ? target : '活力'}潜力`}</b>{(highPotentialType && selectionOnly || eligibleOnly) ? <span><i style={{background:highPotentialType?COLORS[TYPES.indexOf(highPotentialType)]:'#5570d9'}}/>仅显示高潜力</span> : <><span><i style={{background:'#5a70dd'}}/>高潜力</span><span><i style={{background:'#96a7ec'}}/>中等潜力</span><span><i style={{background:'#d1d8ec'}}/>低潜力</span></>}</div>}
    {!data && <div className="map-loading">正在读取街坊边界…</div>}
  </div>;
}
