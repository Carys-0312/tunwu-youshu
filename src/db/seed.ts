import type { TableName } from '@/types/models';
import type { Row } from './driver';
import { addDays, todayISO } from '@/utils/date';

/**
 * 第 1 步的假数据：覆盖正常、临期、已过期、低库存、开封五种状态，
 * 让管家页和库存页一打开就有东西可看。日期相对「今天」生成。
 */
export function buildSeedRows(): Record<TableName, Row[]> {
  const today = todayISO();
  const now = `${today} 09:00:00`;

  const locations: Row[] = [
    { id: 'loc-desk', name: '书桌柜', parent_id: null, sort: 1 },
    { id: 'loc-bed', name: '床下箱', parent_id: null, sort: 2 },
    { id: 'loc-fridge', name: '冰箱', parent_id: null, sort: 3 },
    { id: 'loc-freezer', name: '冷冻室', parent_id: 'loc-fridge', sort: 5 },
    { id: 'loc-med', name: '药箱', parent_id: null, sort: 4 },
  ];

  const items: Row[] = [
    {
      id: 'item-milk',
      name: '蒙牛纯牛奶 250ml',
      category: '饮品',
      image: null,
      location_id: 'loc-fridge',
      unit: '盒',
      quantity: 6,
      threshold: 3,
      storage_text: '冷藏 2-6℃',
      calories: 150,
      is_shared: 0,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-juice',
      name: '农夫山泉 NFC 橙汁 300ml',
      category: '饮品',
      image: null,
      location_id: 'loc-fridge',
      unit: '瓶',
      quantity: 2,
      threshold: 1,
      storage_text: '冷藏 2-6℃',
      calories: 135,
      is_shared: 0,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-apple',
      name: '红富士苹果',
      category: '水果',
      image: null,
      location_id: 'loc-fridge',
      unit: '个',
      quantity: 3,
      threshold: 2,
      storage_text: '冷藏 0-4℃',
      calories: 95,
      is_shared: 0,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-dumpling',
      name: '三全速冻水饺 500g',
      category: '冷冻',
      image: null,
      location_id: 'loc-freezer',
      unit: '袋',
      quantity: 1,
      threshold: 1,
      storage_text: '冷冻 -18℃',
      calories: 550,
      is_shared: 0,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-amox',
      name: '阿莫西林胶囊',
      category: '药品',
      image: null,
      location_id: 'loc-med',
      unit: '盒',
      quantity: 2,
      threshold: 1,
      storage_text: '密封，阴凉干燥处',
      calories: null,
      is_shared: 1,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-vc',
      name: '维C泡腾片',
      category: '药品',
      image: null,
      location_id: 'loc-med',
      unit: '瓶',
      quantity: 1,
      threshold: 1,
      storage_text: '密封，避光干燥处',
      calories: null,
      is_shared: 1,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-tissue',
      name: '抽纸',
      category: '日用品',
      image: null,
      location_id: 'loc-bed',
      unit: '包',
      quantity: 3,
      threshold: 5,
      storage_text: '常温干燥处',
      calories: null,
      is_shared: 0,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-detergent',
      name: '洗衣液 1kg',
      category: '日用品',
      image: null,
      location_id: 'loc-bed',
      unit: '瓶',
      quantity: 1,
      threshold: 1,
      storage_text: '常温避光',
      calories: null,
      is_shared: 0,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-chips',
      name: '乐事薯片',
      category: '食品',
      image: null,
      location_id: 'loc-desk',
      unit: '包',
      quantity: 2,
      threshold: 1,
      storage_text: '常温阴凉处',
      calories: 150,
      is_shared: 0,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-mask',
      name: '医用外科口罩',
      category: '日用品',
      image: null,
      location_id: 'loc-desk',
      unit: '包',
      quantity: 40,
      threshold: 10,
      storage_text: '干燥通风处',
      calories: null,
      is_shared: 1,
      status: 'active',
      created_at: now,
    },
    {
      id: 'item-soy',
      name: '海天生抽 500ml',
      category: '调味',
      image: null,
      location_id: 'loc-desk',
      unit: '瓶',
      quantity: 1,
      threshold: 1,
      storage_text: '开封后冷藏',
      calories: 65,
      is_shared: 0,
      status: 'active',
      created_at: now,
    },
  ];

  const batches: Row[] = [
    { id: 'b-milk-1', item_id: 'item-milk', production_date: addDays(-20), expiry_date: addDays(5), opened_at: null, pao_months: null, quantity: 6 },
    { id: 'b-juice-1', item_id: 'item-juice', production_date: addDays(-10), expiry_date: addDays(20), opened_at: null, pao_months: null, quantity: 2 },
    { id: 'b-apple-1', item_id: 'item-apple', production_date: null, expiry_date: addDays(6), opened_at: null, pao_months: null, quantity: 3 },
    { id: 'b-dumpling-1', item_id: 'item-dumpling', production_date: addDays(-30), expiry_date: addDays(120), opened_at: null, pao_months: null, quantity: 1 },
    { id: 'b-amox-1', item_id: 'item-amox', production_date: addDays(-200), expiry_date: addDays(45), opened_at: null, pao_months: null, quantity: 2 },
    { id: 'b-vc-1', item_id: 'item-vc', production_date: addDays(-400), expiry_date: addDays(-12), opened_at: null, pao_months: null, quantity: 1 },
    { id: 'b-chips-1', item_id: 'item-chips', production_date: addDays(-30), expiry_date: addDays(60), opened_at: null, pao_months: null, quantity: 2 },
    { id: 'b-soy-1', item_id: 'item-soy', production_date: null, expiry_date: null, opened_at: addDays(-60), pao_months: 6, quantity: 1 },
    { id: 'b-det-1', item_id: 'item-detergent', production_date: null, expiry_date: null, opened_at: addDays(-15), pao_months: 12, quantity: 1 },
  ];

  const consumption: Row[] = [
    { id: 'c-1', batch_id: 'b-milk-1', delta: 2, source: 'manual', created_at: `${addDays(-3)} 08:30:00` },
    { id: 'c-2', batch_id: 'b-milk-1', delta: 1, source: 'manual', created_at: `${addDays(-1)} 21:10:00` },
    { id: 'c-3', batch_id: 'b-chips-1', delta: 1, source: 'manual', created_at: `${addDays(-2)} 15:00:00` },
    { id: 'c-4', batch_id: 'b-vc-1', delta: 1, source: 'manual', created_at: `${addDays(-20)} 10:00:00` },
  ];

  const shopping: Row[] = [
    { id: 's-tissue', item_id: 'item-tissue', name: '抽纸', qty: 2, section: '日用', status: 'pending' },
    { id: 's-detergent', item_id: 'item-detergent', name: '洗衣液', qty: 1, section: '日用', status: 'pending' },
    { id: 's-battery', item_id: null, name: '5 号电池', qty: 4, section: '数码', status: 'pending' },
    { id: 's-mask', item_id: 'item-mask', name: '口罩', qty: 1, section: '日用', status: 'done' },
  ];

  const reminders: Row[] = [
    { id: 'r-milk', type: 'expiry', target_id: 'b-milk-1', fire_at: `${addDays(5)} 09:00:00`, channel: 'local', status: 'pending' },
    { id: 'r-vc', type: 'expiry', target_id: 'b-vc-1', fire_at: `${addDays(-9)} 09:00:00`, channel: 'local', status: 'dismissed' },
  ];

  const alias: Row[] = [
    { id: 'a-1', raw_text: '牛奶', item_id: 'item-milk', count: 3 },
    { id: 'a-2', raw_text: '纸巾', item_id: 'item-tissue', count: 1 },
  ];

  const meta: Row[] = [
    { key: 'schema_version', value: '1' },
    { key: 'seeded_at', value: now },
  ];

  return {
    location: locations,
    item: items,
    batch: batches,
    consumption,
    shopping_item: shopping,
    reminder: reminders,
    alias,
    schema_meta: meta,
  };
}
