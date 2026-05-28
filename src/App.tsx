import { useState, useRef, useEffect, useMemo } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  UploadCloud,
  RefreshCw,
  Map as MapIcon,
  Activity,
  Lightbulb,
  Info,
  Sparkles,
  UserCircle2
} from 'lucide-react';
import { cn } from './lib/utils';
import { motion, AnimatePresence } from 'motion/react';
import Markdown from 'react-markdown';
import * as XLSX from 'xlsx';

import csvFileUrl from './output_result.csv?url';
import geoJsonFileUrl from './深圳街坊_评分带活力_ToJSON.geojson?url';

type PotentialLevel = '高潜力' | '中等潜力' | '低潜力';

type VitalityType =
  | '产城融合型'
  | '公共休闲型'
  | '商业中心型'
  | '生态人文型'
  | '市井烟火型'
  | '消费体验型';

type VitalityStatus = {
  type: VitalityType;
  potential: PotentialLevel;
  potentialScore: string;
};

type CsvReportRow = {
  Block_ID: string;
  types: string;
  potential_class: string;
  potential_score: string;
  L1_is_matched: string;
  L1_recommendations: string;
  L2_is_matched: string;
  L2_recommendations: string;
  L3_is_matched: string;
  L3_recommendations: string;
  L4_recommendations: string;
};

type ParcelInfo = {
  vitalityStatusList: VitalityStatus[];
};

type TypeFilter = 'all' | VitalityType;

const CSV_URL_CANDIDATES = [csvFileUrl];

const VITALITY_FILTERS: Array<{ key: VitalityType; color: string }> = [
  { key: '产城融合型', color: '#2563eb' },
  { key: '公共休闲型', color: '#f97316' },
  { key: '商业中心型', color: '#16a34a' },
  { key: '生态人文型', color: '#dc2626' },
  { key: '市井烟火型', color: '#7c3aed' },
  { key: '消费体验型', color: '#0891b2' }
];

const VITALITY_TYPES: VitalityType[] = VITALITY_FILTERS.map(item => item.key);

const POTENTIAL_BADGE_CLASS: Record<PotentialLevel, string> = {
  高潜力: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  中等潜力: 'text-amber-700 bg-amber-50 border-amber-200',
  低潜力: 'text-slate-600 bg-slate-100 border-slate-200'
};

const getFeatureId = (feature: any) =>
  feature?.properties?.Block_ID ||
  feature?.properties?.BLOCK_ID ||
  feature?.properties?.block_id ||
  feature?.properties?.OBJECTID ||
  feature?.properties?.OBJECT ||
  feature?.properties?.id ||
  feature?.id?.toString() ||
  '未知ID';

const normalizePotential = (rawValue: unknown): PotentialLevel => {
  const text = String(rawValue ?? '').trim();
  if (!text) return '低潜力';

  if (text.includes('高') || /high/i.test(text)) return '高潜力';
  if (text.includes('中') || /medium|mid/i.test(text)) return '中等潜力';
  if (text.includes('低') || /low/i.test(text)) return '低潜力';

  return '低潜力';
};

const normalizeCsvValue = (value: unknown) => String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();

const splitCellLines = (value: unknown) =>
  normalizeCsvValue(value)
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

const formatNumberedLines = (value: unknown) => {
  const lines = splitCellLines(value);
  if (lines.length === 0) return '- 暂无';
  return lines.map((line, idx) => `${idx + 1}. ${line}`).join('\n');
};

const normalizeBlockId = (value: unknown) => {
  const raw = normalizeCsvValue(value).replace(/,/g, '');
  if (!raw) return '';

  const numeric = Number(raw);
  if (Number.isFinite(numeric)) {
    if (Number.isInteger(numeric)) return String(numeric);
    const rounded = numeric.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    return rounded;
  }

  return raw.replace(/\.0+$/, '');
};

const normalizeTypeName = (value: unknown) => normalizeCsvValue(value).replace(/\s+/g, '');

const isReadableChineseCsv = (text: string) =>
  VITALITY_TYPES.some(type => text.includes(type)) || text.includes('高潜力') || text.includes('中等潜力') || text.includes('低潜力');

const parseCsvTextRows = (csvText: string): CsvReportRow[] => {
  const workbook = XLSX.read(csvText, { type: 'string' });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];

  const sheet = workbook.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: false
  });

  return rawRows.map(row => ({
    Block_ID: normalizeCsvValue(row.Block_ID),
    types: normalizeCsvValue(row.types),
    potential_class: normalizeCsvValue(row.potential_class),
    potential_score: normalizeCsvValue(row.potential_score),
    L1_is_matched: normalizeCsvValue(row.L1_is_matched),
    L1_recommendations: normalizeCsvValue(row.L1_recommendations),
    L2_is_matched: normalizeCsvValue(row.L2_is_matched),
    L2_recommendations: normalizeCsvValue(row.L2_recommendations),
    L3_is_matched: normalizeCsvValue(row.L3_is_matched),
    L3_recommendations: normalizeCsvValue(row.L3_recommendations),
    L4_recommendations: normalizeCsvValue(row.L4_recommendations)
  }));
};

const decodeCsvBuffer = (buffer: ArrayBuffer) => {
  const utf8Text = new TextDecoder('utf-8').decode(buffer);
  if (isReadableChineseCsv(utf8Text)) return utf8Text;

  try {
    const gbText = new TextDecoder('gb18030').decode(buffer);
    if (isReadableChineseCsv(gbText)) return gbText;
    return gbText;
  } catch {
    return utf8Text;
  }
};

const getTypeRowFromBlockRows = (blockRows: CsvReportRow[], type: VitalityType) => {
  const targetType = normalizeTypeName(type);
  const exact = blockRows.find(row => normalizeTypeName(row.types) === targetType);
  if (exact) return exact;

  const idx = VITALITY_TYPES.indexOf(type);
  if (idx >= 0 && blockRows[idx]) return blockRows[idx];

  return undefined;
};

const buildGeoJsonWithPotentialFields = (data: any) => ({
  ...data,
  features: (data.features || []).map((feature: any) => {
    const properties = { ...(feature.properties || {}) };

    VITALITY_TYPES.forEach((type, idx) => {
      const potential = normalizePotential(properties[type]);
      properties[`__potential_${idx}`] = potential;
      properties[`__high_${idx}`] = potential === '高潜力';
    });

    properties.__blockId = getFeatureId(feature);

    return {
      ...feature,
      properties
    };
  })
});

const buildVitalityStatusListFromFeature = (feature: any): VitalityStatus[] => {
  const props = feature?.properties || {};
  return VITALITY_TYPES.map((type, idx) => ({
    type,
    potential: (props[`__potential_${idx}`] as PotentialLevel) || normalizePotential(props[type]),
    potentialScore: '--'
  }));
};

const buildVitalityStatusListFromCsv = (rows: CsvReportRow[], fallbackList: VitalityStatus[]): VitalityStatus[] => {
  const fallbackMap = new Map<VitalityType, VitalityStatus>(fallbackList.map(item => [item.type, item]));

  return VITALITY_TYPES.map(type => {
    const matched = getTypeRowFromBlockRows(rows, type);
    if (!matched) {
      return fallbackMap.get(type) || { type, potential: '低潜力', potentialScore: '--' };
    }

    return {
      type,
      potential: normalizePotential(matched.potential_class),
      potentialScore: normalizeCsvValue(matched.potential_score) || '--'
    };
  });
};

const buildStrategyReportFromCsv = (row: CsvReportRow, type: VitalityType) => {
  const potentialClass = normalizePotential(row.potential_class);
  const potentialScore = normalizeCsvValue(row.potential_score) || '--';

  return `# ${type}\n\n**潜力等级：${potentialClass}**\n**潜力得分：${potentialScore}**\n\n## 1. L1-刚性基底约束\n\n**已满足配方：**\n${formatNumberedLines(row.L1_is_matched)}\n\n**【未满足配方】差距分析与调整目标：**\n${formatNumberedLines(row.L1_recommendations)}\n\n## 2. L2-法定规划重构\n\n**已满足配方：**\n${formatNumberedLines(row.L2_is_matched)}\n\n**【未满足配方】差距分析与调整目标：**\n${formatNumberedLines(row.L2_recommendations)}\n\n## 3. L3-更新方案优化\n\n**已满足配方：**\n${formatNumberedLines(row.L3_is_matched)}\n\n**【未满足配方】差距分析与调整目标：**\n${formatNumberedLines(row.L3_recommendations)}\n\n## 4. L4-场景业态运营\n\n**运营策略建议：**\n${formatNumberedLines(row.L4_recommendations)}\n`;
};

const loadCsvRows = async (): Promise<CsvReportRow[]> => {
  let lastError = '';

  for (const source of CSV_URL_CANDIDATES) {
    try {
      const url = `${source}${source.includes('?') ? '&' : '?'}t=${Date.now()}`;
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) {
        lastError = `HTTP ${response.status}`;
        continue;
      }

      const buffer = await response.arrayBuffer();
      const csvText = decodeCsvBuffer(buffer);
      return parseCsvTextRows(csvText);
    } catch (err) {
      lastError = err instanceof Error ? err.message : '未知错误';
    }
  }

  throw new Error(`无法读取 output_result.csv（${lastError || '请检查文件路径与访问权限'}）`);
};

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export default function App() {
  const [geoJsonData, setGeoJsonData] = useState<any>(null);
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const [activeTypeFilter, setActiveTypeFilter] = useState<TypeFilter>('all');

  const [vitalityStatusList, setVitalityStatusList] = useState<VitalityStatus[]>([]);
  const [currentStrategyType, setCurrentStrategyType] = useState<VitalityType | null>(null);
  const [strategyText, setStrategyText] = useState<string>('');
  const [isStrategyPanelVisible, setIsStrategyPanelVisible] = useState(false);
  const [isGeneratingStrategy, setIsGeneratingStrategy] = useState(false);

  const [sessionCache, setSessionCache] = useState<Record<string, ParcelInfo>>({});

  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const strategyTitleRef = useRef<HTMLDivElement>(null);
  const parcelTypeCountMap = useMemo(() => {
    const counter: Record<VitalityType, number> = {
      产城融合型: 0,
      公共休闲型: 0,
      商业中心型: 0,
      生态人文型: 0,
      市井烟火型: 0,
      消费体验型: 0
    };

    if (geoJsonData?.features) {
      geoJsonData.features.forEach((feature: any) => {
        VITALITY_TYPES.forEach((type, idx) => {
          if (feature.properties?.[`__high_${idx}`]) {
            counter[type] += 1;
          }
        });
      });
    }

    return counter;
  }, [geoJsonData]);

  useEffect(() => {
    if (map.current) return;

    const initMap = () => {
      if (!document.getElementById('map')) return;

      map.current = new maplibregl.Map({
        container: 'map',
        style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
        center: [114.0579, 22.5431],
        zoom: 12
      });

      popupRef.current = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        className: 'custom-plot-popup'
      });

      map.current.on('load', () => {
        map.current?.resize();
      });
    };

    setTimeout(initMap, 100);

    return () => {
      map.current?.remove();
      map.current = null;
    };
  }, []);

  // 💡 新增：打开网页时，自动读取并加载同级目录下的 GeoJSON 动作
  useEffect(() => {
    const loadDefaultGeoJson = async () => {
      try {
        // 直接请求 Vite 帮我们处理好的资源定位 URL
        const response = await fetch(geoJsonFileUrl);
        if (!response.ok) throw new Error('无法读取默认 GeoJSON 文件');

        const json = await response.json();
        const geoJsonWithPotential = buildGeoJsonWithPotentialFields(json);

        // 塞入状态机，初始化各种面板状态
        setGeoJsonData(geoJsonWithPotential);
        setSelectedFeatureId(null);
        setVitalityStatusList([]);
        setCurrentStrategyType(null);
        setStrategyText('');
        setIsStrategyPanelVisible(false);
        setIsGeneratingStrategy(false);
        setSessionCache({});
        setActiveTypeFilter('all');

        // 💡 定时器：轮询检查地图图层是否加载完毕，一旦地图好了就立刻画地块
        const checkMapReady = setInterval(() => {
          if (map.current && map.current.isStyleLoaded()) {
            addGeoJsonToMap(geoJsonWithPotential);
            clearInterval(checkMapReady);
          }
        }, 200);

      } catch (err) {
        console.error('自动加载地块数据失败:', err);
      }
    };

    loadDefaultGeoJson();
  }, []); // 空依赖，确保只在页面打开时执行一次




  const applyTypeFilter = (type: TypeFilter) => {
    if (!map.current) return;

    const layers = ['geojson-layer', 'geojson-layer-outline', 'geojson-layer-highlight'];

    let filter: any = null;
    if (type !== 'all') {
      const idx = VITALITY_TYPES.indexOf(type);
      filter = ['==', ['get', `__high_${idx}`], true];
    }

    layers.forEach(layerId => {
      if (map.current?.getLayer(layerId)) {
        map.current.setFilter(layerId, filter);
      }
    });
  };

  useEffect(() => {
    applyTypeFilter(activeTypeFilter);
  }, [activeTypeFilter, geoJsonData]);

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = e => {
      try {
        const json = JSON.parse(e.target?.result as string);
        const geoJsonWithPotential = buildGeoJsonWithPotentialFields(json);

        setGeoJsonData(geoJsonWithPotential);
        setSelectedFeatureId(null);
        setVitalityStatusList([]);
        setCurrentStrategyType(null);
        setStrategyText('');
        setIsStrategyPanelVisible(false);
        setIsGeneratingStrategy(false);
        setSessionCache({});
        setActiveTypeFilter('all');

        addGeoJsonToMap(geoJsonWithPotential);
      } catch {
        alert('无效的 GeoJSON 文件');
      }
    };
    reader.readAsText(file);
  };

  const addGeoJsonToMap = (data: any) => {
    if (!map.current) return;

    if (map.current.getLayer('geojson-layer')) map.current.removeLayer('geojson-layer');
    if (map.current.getLayer('geojson-layer-outline')) map.current.removeLayer('geojson-layer-outline');
    if (map.current.getLayer('geojson-layer-highlight')) map.current.removeLayer('geojson-layer-highlight');
    if (map.current.getSource('geojson-source')) map.current.removeSource('geojson-source');

    map.current.addSource('geojson-source', {
      type: 'geojson',
      data,
      generateId: true
    });

    map.current.addLayer({
      id: 'geojson-layer',
      type: 'fill',
      source: 'geojson-source',
      paint: {
        'fill-color': '#2563eb',
        'fill-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 0.62, 0.35]
      }
    });

    map.current.addLayer({
      id: 'geojson-layer-outline',
      type: 'line',
      source: 'geojson-source',
      paint: {
        'line-color': '#0f172a',
        'line-width': 1.1,
        'line-opacity': 0.5
      }
    });

    map.current.addLayer({
      id: 'geojson-layer-highlight',
      type: 'line',
      source: 'geojson-source',
      paint: {
        'line-color': '#f8fafc',
        'line-width': 3,
        'line-opacity': ['case', ['boolean', ['feature-state', 'selected'], false], 1, 0]
      }
    });

    applyTypeFilter(activeTypeFilter);

    try {
      const bounds = new maplibregl.LngLatBounds();
      data.features.forEach((feature: any) => {
        if (feature.geometry.type === 'Polygon') {
          feature.geometry.coordinates[0].forEach((coord: any) => bounds.extend(coord));
        } else if (feature.geometry.type === 'MultiPolygon') {
          feature.geometry.coordinates.forEach((polygon: any) => {
            polygon[0].forEach((coord: any) => bounds.extend(coord));
          });
        }
      });
      map.current.fitBounds(bounds, { padding: 50 });
    } catch (e) {
      console.warn('Could not calculate bounds', e);
    }

    let hoveredStateId: string | number | null = null;
    let selectedStateId: string | number | null = null;

    map.current.on('mousemove', 'geojson-layer', e => {
      if (!map.current || !e.features || e.features.length === 0) return;
      map.current.getCanvas().style.cursor = 'pointer';

      const feature = e.features[0];
      const featureId = getFeatureId(feature);

      if (hoveredStateId !== null) {
        map.current.setFeatureState({ source: 'geojson-source', id: hoveredStateId }, { hover: false });
      }
      hoveredStateId = feature.id as number;
      map.current.setFeatureState({ source: 'geojson-source', id: hoveredStateId }, { hover: true });

      if (popupRef.current) {
        popupRef.current
          .setLngLat(e.lngLat)
          .setHTML(
            `<div style="padding:6px 8px;font-size:12px;font-weight:600;color:#0f172a;">地块编号: ${featureId}</div>`
          )
          .addTo(map.current);
      }
    });

    map.current.on('mouseleave', 'geojson-layer', () => {
      if (!map.current) return;
      map.current.getCanvas().style.cursor = '';
      if (hoveredStateId !== null) {
        map.current.setFeatureState({ source: 'geojson-source', id: hoveredStateId }, { hover: false });
      }
      hoveredStateId = null;
      popupRef.current?.remove();
    });

    map.current.on('click', 'geojson-layer', e => {
      if (!map.current || !e.features || e.features.length === 0) return;

      const feature = e.features[0];
      const featureId = getFeatureId(feature);

      if (selectedStateId !== null) {
        map.current.setFeatureState({ source: 'geojson-source', id: selectedStateId }, { selected: false });
      }
      selectedStateId = feature.id as number;
      map.current.setFeatureState({ source: 'geojson-source', id: selectedStateId }, { selected: true });

      void handleFeatureSelect(feature, featureId);
    });
  };

  const handleFeatureSelect = async (feature: any, featureId?: string) => {
    const blockId = normalizeBlockId(featureId || getFeatureId(feature));
    setSelectedFeatureId(blockId);
    setCurrentStrategyType(null);
    setStrategyText('');
    setIsStrategyPanelVisible(false);

    const fallbackList = buildVitalityStatusListFromFeature(feature);
    setVitalityStatusList(fallbackList);

    if (sessionCache[blockId]) {
      setVitalityStatusList(sessionCache[blockId].vitalityStatusList);
    }

    try {
      const rows = await loadCsvRows();
      const blockRows = rows.filter(row => normalizeBlockId(row.Block_ID) === normalizeBlockId(blockId));
      if (blockRows.length === 0) {
        const fallbackNoScore = fallbackList.map(item => ({ ...item, potentialScore: '--' }));
        setVitalityStatusList(fallbackNoScore);
        setSessionCache(prev => ({
          ...prev,
          [blockId]: {
            vitalityStatusList: fallbackNoScore
          }
        }));
        return;
      }

      const mergedList = buildVitalityStatusListFromCsv(blockRows, fallbackList);
      setVitalityStatusList(mergedList);

      setSessionCache(prev => ({
        ...prev,
        [blockId]: {
          vitalityStatusList: mergedList
        }
      }));
    } catch {
      setVitalityStatusList(fallbackList);
    }
  };

  const handleGenerateStrategy = async (type: VitalityType) => {
    if (!selectedFeatureId || isGeneratingStrategy) return;

    setIsStrategyPanelVisible(true);
    setCurrentStrategyType(type);
    setIsGeneratingStrategy(true);
    setStrategyText('');

    try {
      const rows = await loadCsvRows();
      const blockRows = rows.filter(row => normalizeBlockId(row.Block_ID) === normalizeBlockId(selectedFeatureId));
      const matchedRow = getTypeRowFromBlockRows(blockRows, type);

      if (!matchedRow) {
        const noDataTip = `⚠️ 未查询到该地块的报告数据\n\n当前 Block_ID: ${selectedFeatureId}\n类型: ${type}\n\n请检查 output_result.csv 中是否存在对应的 Block_ID + types 记录。`;
        for (let i = 1; i <= noDataTip.length; i++) {
          setStrategyText(noDataTip.slice(0, i));
          await delay(4);
        }
        setIsGeneratingStrategy(false);
        return;
      }

      const fullText = buildStrategyReportFromCsv(matchedRow, type);
      for (let i = 1; i <= fullText.length; i++) {
        setStrategyText(fullText.slice(0, i));
        await delay(5);
      }
      setTimeout(() => {
        strategyTitleRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);


    } catch (error) {
      const errMsg = error instanceof Error ? error.message : '读取 CSV 失败';
      setStrategyText(`⚠️ ${errMsg}`);
    } finally {
      setIsGeneratingStrategy(false);
    }
  };

  const topNavTabs = ['首页', '地图管理', '数据中心', '模型中心', '策略库', '报表中心', '系统管理'];

  return (
    <div className="flex flex-col h-screen w-full app-shell text-slate-900 overflow-hidden">
      {/* 💡 新增：全局 Toast 提示，利用 isGeneratingStrategy 状态控制显隐 */}
      <AnimatePresence>
        {isGeneratingStrategy && (
          <motion.div
            initial={{ opacity: 0, y: 20, x: '-50%' }} // 从下往上滑入
            animate={{ opacity: 1, y: 0, x: '-50%' }}
            exit={{ opacity: 0, y: 20, x: '-50%' }}   // 向下滑出
            className="fixed bottom-12 left-1/2 z-[100] flex items-center px-5 py-2.5 rounded-full bg-slate-900/95 backdrop-blur-sm text-white shadow-xl text-sm font-medium whitespace-nowrap"
          >
            <RefreshCw className="w-4 h-4 mr-2 animate-spin text-sky-400" />
            策略生成中，请稍候...
          </motion.div>
        )}
      </AnimatePresence>
      <header className="h-12 app-header flex items-center justify-between px-6 z-20 shrink-0">
        <div className="flex items-center min-w-0">
          <MapIcon className="w-5 h-5 mr-3 text-sky-300 shrink-0" />
          <h1 className="text-[15px] font-semibold tracking-wide text-slate-100 whitespace-nowrap">深圳地块活力配方平台</h1>
          <nav className="ml-8 hidden xl:flex items-center gap-2">
            {topNavTabs.map(tab => {
              const isActive = tab === '地图管理';
              return (
                <button
                  key={tab}
                  type="button"
                  disabled
                  className={cn(
                    'h-6 px-4 text-xs rounded-sm border transition-colors',
                    isActive
                      ? 'bg-white/18 border-sky-200/45 text-white shadow-[inset_0_-2px_0_rgba(255,255,255,0.16)]'
                      : 'bg-white/6 border-transparent text-slate-200/85'
                  )}
                >
                  {tab}
                </button>
              );
            })}
          </nav>
        </div>
        <div className="flex items-center gap-2 text-slate-100">
          <span className="text-xs text-slate-200">规划管理员</span>
          <div className="relative">
            <UserCircle2 className="w-8 h-8 text-sky-100" />
            <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-400 border border-slate-900"></span>
          </div>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        <div className="flex-1 relative w-full h-full bg-slate-100">
          <div id="map" ref={mapContainer} className="absolute inset-0 w-full h-full" />

          {geoJsonData && (
            <div className="absolute top-3 left-4 right-4 z-20">
              <div className="bg-white/96 backdrop-blur-sm border border-slate-200 rounded-md shadow-sm p-2.5">
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => setActiveTypeFilter('all')}
                    className={cn(
                      'h-8 px-3 text-xs rounded-sm border transition-colors',
                      activeTypeFilter === 'all'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                    )}
                  >
                    全部 ({geoJsonData.features?.length || 0})
                  </button>
                  {VITALITY_FILTERS.map(item => (
                    <button
                      key={item.key}
                      onClick={() => setActiveTypeFilter(item.key)}
                      className={cn(
                        'h-8 px-3 text-xs rounded-sm border transition-colors flex items-center gap-1.5',
                        activeTypeFilter === item.key
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                      )}
                    >
                      <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: item.color }}></span>
                      {item.key} ({parcelTypeCountMap[item.key]})
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

{/* 记得加上 relative 方便以后定位 */}
        <aside className="w-[500px] app-panel z-10 flex flex-col h-full shrink-0 relative">
          <div className="px-5 pt-5 pb-4 border-b border-sky-100/70 bg-white shrink-0">
            
            {/* 💡 关键修复：新增这一层 div 包裹它们，让它们左右对齐，且不破坏外部闭合 */}
            <div className="flex items-center justify-between">
              
              <h2 className="text-[14px] font-semibold text-slate-800 flex items-center">
                <Activity className="w-4.5 h-4.5 mr-2 text-blue-700" />
                地块分析面板
              </h2>
              
              {geoJsonData && (
                <span className="text-xs text-emerald-700 font-bold bg-emerald-50 px-2.5 py-1.5 rounded-sm border border-emerald-200 flex items-center">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 mr-2 animate-pulse"></span>
                  分析地块已加载
                </span>
              )}
              
            </div> {/* 💡 关上排版用的 div */}
            
            {/* 注意：不要在这里加 </div>，把外层的闭合留给下面的代码去关 */}

            {/* 💡 只有在没有数据时才显示加载框，加载完成后这块区域自动消失 */}
            {!geoJsonData && (
              <div className="mt-4 border border-dashed border-slate-200 rounded-md p-6 flex flex-col items-center justify-center text-center bg-slate-50/50">
                <RefreshCw className="w-5 h-5 text-blue-600 animate-spin mb-2" />
                <h3 className="text-sm font-medium text-slate-700">正在解析深圳地块数据...</h3>
                <p className="text-xs text-slate-400 mt-1">首次加载可能需要几秒钟，请稍候</p>
              </div>
            )}

            {geoJsonData && (
              <div className="mt-4 bg-slate-50 border border-slate-200 rounded-sm p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center min-w-0">
                    <Info className="w-4 h-4 text-slate-500 mr-2 shrink-0" />
                    <span className="text-xs text-slate-500 mr-1">当前地块 Block_ID</span>
                    <span className="text-sm font-semibold text-slate-800 truncate">{selectedFeatureId || '-'}</span>
                  </div>
                  <div className="flex items-center min-w-0 justify-end">
                    {!selectedFeatureId && <span className="text-xs text-slate-400">请在左侧地图点击地块，加载分析内容。</span>}
                  </div>
                </div>
              </div>
            )}
          </div>

          {geoJsonData && (
            <div className="px-5 pb-5 pt-4 flex-1 overflow-y-auto bg-slate-50/40">
              <AnimatePresence mode="wait">
                {!selectedFeatureId ? (
                  <motion.div
                    key="empty"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="h-full min-h-[180px] bg-white border border-slate-200 rounded-sm flex items-center justify-center text-sm text-slate-400"
                  >
                    请选择地块以查看详细分析结果
                  </motion.div>
                ) : (
                  <motion.div
                    key={selectedFeatureId + (currentStrategyType || '')}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="space-y-3"
                  >
                    <div className="bg-white border border-slate-200 rounded-sm p-4">
                      <div className="flex items-center gap-2 mb-3">
                        <button className="h-8 px-3 rounded-sm border border-blue-700 bg-white text-blue-700 text-xs font-bold flex items-center">
                          <Activity className="w-3.5 h-3.5 mr-1.5" />
                          地块活力现状潜力研判
                        </button>
                      </div>
                      <div className="space-y-2">
                        {vitalityStatusList.map(item => (
                          <div key={item.type} className="min-h-11 px-3 py-2 rounded-sm border border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
                            <div className="min-w-0 flex items-center gap-2">
                              <span className="text-sm text-slate-800 font-medium">{item.type}</span>
                              <span className={cn('text-xs px-2 py-0.5 rounded-sm border', POTENTIAL_BADGE_CLASS[item.potential])}>{item.potential}</span>
                            </div>
                            <div className="ml-auto flex items-center gap-3 shrink-0">
                              <span className="w-[72px] text-right text-xs text-slate-500 tabular-nums">{item.potentialScore || '--'}</span>
                              {item.potential === '高潜力' ? (
                                <button
                                  onClick={() => void handleGenerateStrategy(item.type)}
                                  disabled={isGeneratingStrategy}
                                  className="h-7 px-2.5 rounded-sm bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center"
                                >
                                  <Sparkles className="w-3 h-3 mr-1" />
                                  生成策略
                                </button>
                              ) : (
                                <span className="text-xs text-slate-400 w-[56px] text-right">-</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {isStrategyPanelVisible && (
                      <div className="bg-white border border-slate-200 rounded-sm p-4 space-y-3">
                        {/* 💡 关键点：这里加上了 ref={strategyTitleRef} */}
                        <div ref={strategyTitleRef} className="flex items-center gap-2">
                          <button className="h-8 px-3 rounded-sm border border-blue-700 bg-white text-blue-700 text-xs font-bold">
                            推荐更新方案研究报告
                          </button>
                          {currentStrategyType && (
                            <span className="text-xs text-blue-700 bg-blue-50 border border-blue-100 px-2 py-1 rounded-sm">{currentStrategyType}</span>
                          )}
                        </div>

                        <div className="min-h-[220px] max-h-[440px] overflow-y-auto bg-slate-50 border border-slate-200 rounded-sm p-3">
                          {strategyText ? (
                            <div className="markdown-container">
                              <Markdown
                                components={{
                                  h1: ({ ...props }) => <h1 className="text-base font-semibold text-slate-900 mb-3" {...props} />,
                                  h2: ({ ...props }) => <h2 className="text-sm font-semibold text-slate-900 mt-4 mb-2 border-l-2 border-blue-600 pl-2" {...props} />,
                                  ol: ({ ...props }) => <ol className="list-decimal pl-5 space-y-1.5 mb-2" {...props} />,
    
                                  // 👇 建议顺便把 ul（无序列表）加上 list-disc，防止无序列表的圆点也不见了
                                  ul: ({ ...props }) => <ul className="list-disc pl-5 space-y-1.5 mb-2" {...props} />,
                                  p: ({ ...props }) => <p className="text-sm text-slate-700 leading-relaxed mb-2" {...props} />,
                                  ul: ({ ...props }) => <ul className="space-y-1.5 mb-2" {...props} />,
                                  li: ({ ...props }) => <li className="text-sm text-slate-700 leading-relaxed" {...props} />,
                                  strong: ({ ...props }) => <strong className="font-semibold text-slate-900" {...props} />
                                }}
                              >
                                {strategyText}
                              </Markdown>
                            </div>
                          ) : isGeneratingStrategy ? (
                            <div className="h-full min-h-[190px] flex items-center justify-center">
                              <div className="text-sm text-blue-700 font-medium flex items-center">
                                <Lightbulb className="w-4 h-4 mr-2 animate-pulse" />
                                正在生成研究报告...
                              </div>
                            </div>
                          ) : (
                            <div className="h-full min-h-[190px] flex items-center justify-center text-sm text-slate-400">
                              点击高潜力类型的“生成策略”后展示报告
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
