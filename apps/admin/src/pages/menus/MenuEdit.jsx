import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ArrowLeft, Save, Plus, Edit2, Trash2, GripVertical, ChevronRight, ChevronDown, ArrowUpToLine } from 'lucide-react';
import { apiClient as api } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import MenuIconFields from './MenuIconFields';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

export default function MenuEdit() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const isNew = id === 'new';

  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [menu, setMenu] = useState({
    name: '',
    slug: '',
    description: '',
    location: 'header',
    status: 'draft',
    items: [],
    meta: {
      maxDepth: 3
    }
  });
  
  const [editingItem, setEditingItem] = useState(null);
  const [showItemForm, setShowItemForm] = useState(false);
  const [activeId, setActiveId] = useState(null);
  const [overId, setOverId] = useState(null);
  const [dropZonePosition, setDropZonePosition] = useState(null); // 'before', 'after', 'child'
  const [collapsedItems, setCollapsedItems] = useState({});

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  useEffect(() => {
    if (!isNew) {
      fetchMenu();
    }
  }, [id]);

  const fetchMenu = async () => {
    try {
      setLoading(true);
      const response = await api.get(`/menus/${id}`);
      setMenu(response.data);
    } catch (error) {
      console.error('Failed to fetch menu:', error);
      toast.error('Menü yüklenemedi: ' + error.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    try {
      setSaving(true);

      if (isNew) {
        const response = await api.post('/menus', menu);
        navigate(`/menus/${response.data._id}`);
      } else {
        await api.put(`/menus/${id}`, menu);
      }

      toast.success('Menü başarıyla kaydedildi!');
    } catch (error) {
      console.error('Failed to save menu:', error);
      toast.error('Menü kaydedilemedi: ' + error.message);
    } finally {
      setSaving(false);
    }
  };

  const handleAddItem = () => {
    setEditingItem({
      title: '',
      type: 'custom',
      url: '',
      target: '_self',
      parentId: null,
      order: menu.items.length,
      isVisible: true
    });
    setShowItemForm(true);
  };

  const handleEditItem = (item) => {
    setEditingItem({ ...item });
    setShowItemForm(true);
  };

  const handleSaveItem = async () => {
    try {
      if (editingItem._id) {
        // Update existing item
        const response = await api.put(`/menus/${id}/items/${editingItem._id}`, editingItem);
        setMenu(response.data);
        const saved = response.data.items?.find((item) => item._id === editingItem._id);
        if (editingItem.iconSvg && saved && !saved.iconSvg) {
          setEditingItem({ ...editingItem, iconSvg: '' });
          toast.error('Öğe kaydedildi ama SVG ikonu okunamadı. 4 KB\'ı geçmeyen, viewBox\'ı olan sade bir çizim deneyin.');
          return;
        }
        toast.success('Menü öğesi güncellendi!');
      } else {
        // Add new item
        const response = await api.post(`/menus/${id}/items`, editingItem);
        setMenu(response.data);
        const known = new Set(menu.items.map((item) => item._id));
        const added = response.data.items?.find((item) => !known.has(item._id));
        if (editingItem.iconSvg && added && !added.iconSvg) {
          setEditingItem({ ...added });
          toast.error('Öğe eklendi ama SVG ikonu okunamadı. 4 KB\'ı geçmeyen, viewBox\'ı olan sade bir çizim deneyin.');
          return;
        }
        toast.success('Menü öğesi eklendi!');
      }
      
      setShowItemForm(false);
      setEditingItem(null);
    } catch (error) {
      console.error('Failed to save item:', error);
      toast.error('Menü öğesi kaydedilemedi: ' + error.message);
    }
  };

  const handleDeleteItem = async (itemId) => {
    if (!confirm('Bu menü öğesini ve alt öğelerini silmek istediğinizden emin misiniz?')) return;
    
    try {
      const response = await api.delete(`/menus/${id}/items/${itemId}`);
      setMenu(response.data);
      toast.success('Menü öğesi silindi!');
    } catch (error) {
      console.error('Failed to delete item:', error);
      toast.error('Menü öğesi silinemedi: ' + error.message);
    }
  };

  const generateSlug = (name) => {
    return name
      .toLowerCase()
      .replace(/ğ/g, 'g')
      .replace(/ü/g, 'u')
      .replace(/ş/g, 's')
      .replace(/ı/g, 'i')
      .replace(/ö/g, 'o')
      .replace(/ç/g, 'c')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  };

  const toggleCollapse = (itemId) => {
    setCollapsedItems(prev => ({
      ...prev,
      [itemId]: !prev[itemId]
    }));
  };

  const handleDragStart = (event) => {
    setActiveId(event.active.id);
  };

  const handleDragOver = (event) => {
    setOverId(event.over?.id || null);
    
    // Determine drop zone position - THREE modes:
    // 'sibling': Insert as sibling (before/after)
    // 'child': Make it a child of the over item
    if (event.over) {
      const activeItem = menu.items.find(item => item._id === event.active.id);
      const overItem = menu.items.find(item => item._id === event.over.id);
      
      if (activeItem && overItem) {
        const activeParentId = activeItem.parentId?.toString() || null;
        const overParentId = overItem.parentId?.toString() || null;
        
        // Same parent level = always sibling reordering
        if (activeParentId === overParentId) {
          setDropZonePosition('sibling');
        } else {
          // Different parent levels
          // If active is child of something and over is parent level = sibling
          // If both at different levels = could be child
          // Check if overItem can have children (not too deep)
          const overItemChildren = menu.items.filter(i => i.parentId?.toString() === overItem._id?.toString());
          
          // If over item has children or is at root level, allow nesting
          const overItemDepth = overItem.parentId ? 1 : 0;
          if (overItemDepth < (menu.meta?.maxDepth || 3)) {
            setDropZonePosition('child');
          } else {
            setDropZonePosition('sibling');
          }
        }
      }
    }
  };

  const handleDragEnd = async (event) => {
    const { active, over } = event;

    setActiveId(null);
    setOverId(null);
    setDropZonePosition(null);

    if (!over || active.id === over.id) {
      return;
    }

    const activeItem = menu.items.find(item => item._id === active.id);
    const overItem = menu.items.find(item => item._id === over.id);

    if (!activeItem || !overItem) return;

    // Check if trying to move item to its own child (prevent circular reference)
    const isDescendant = (parentId, childId) => {
      const parent = menu.items.find(item => item._id === parentId);
      if (!parent) return false;
      if (parent.parentId?.toString() === childId.toString()) return true;
      if (parent.parentId) return isDescendant(parent.parentId, childId);
      return false;
    };

    if (isDescendant(over.id, active.id)) {
      toast.error('Bir menü öğesini kendi alt öğesinin altına taşıyamazsınız!');
      return;
    }

    // Check depth limit function
    const getDepth = (itemId) => {
      const item = menu.items.find(i => i._id === itemId);
      if (!item || !item.parentId) return 0;
      return 1 + getDepth(item.parentId);
    };

    const activeParentId = activeItem.parentId?.toString() || null;
    const overParentId = overItem.parentId?.toString() || null;

    // Determine new parent and calculate new order
    let newParentId;
    let newOrder;

    if (activeParentId === overParentId) {
      // SAME LEVEL: Reorder within same parent
      newParentId = overParentId;

      // Get items at this level, sorted by order
      const levelItems = menu.items
        .filter(item => 
          (item.parentId?.toString() || null) === newParentId
        )
        .sort((a, b) => a.order - b.order);

      // Find where to insert
      const overIndex = levelItems.findIndex(item => item._id === over.id);
      newOrder = overIndex + 1;
    } else {
      // DIFFERENT LEVEL: Could be sibling or child
      // Check if dropZonePosition is 'child' (item will become child of overItem)
      if (dropZonePosition === 'child') {
        // Make it a child of overItem
        newParentId = over.id;
        
        // Check depth limit
        const overItemDepth = getDepth(over.id);
        const newDepth = overItemDepth + 1;
        if (newDepth > (menu.meta?.maxDepth || 3)) {
          toast.error(`Maksimum derinlik (${menu.meta?.maxDepth || 3}) aşılamaz!`);
          return;
        }

        // Get existing children of overItem
        const childItems = menu.items
          .filter(item => item.parentId?.toString() === over.id.toString())
          .sort((a, b) => a.order - b.order);

        // New order as last child
        newOrder = childItems.length;
      } else {
        // Sibling: Move to overItem's parent level
        newParentId = overParentId;

        // Check depth limit
        const depthAtTarget = newParentId ? getDepth(newParentId) + 1 : 0;
        if (depthAtTarget > (menu.meta?.maxDepth || 3)) {
          toast.error(`Maksimum derinlik (${menu.meta?.maxDepth || 3}) aşılamaz!`);
          return;
        }

        // Get items at the new level
        const levelItems = menu.items
          .filter(item => 
            (item.parentId?.toString() || null) === (newParentId?.toString() || null)
          )
          .sort((a, b) => a.order - b.order);

        // Find where to insert
        const overIndex = levelItems.findIndex(item => item._id === over.id);
        newOrder = overIndex + 1;
      }
    }

    // Create updated items with sequential order numbers
    const updates = menu.items.map(item => {
      const itemParentId = item.parentId?.toString() || null;

      if (item._id === active.id) {
        // Moving item gets new parent and order
        return {
          id: item._id,
          order: newOrder,
          parentId: newParentId
        };
      }

      // Recalculate order for items in the target parent
      if (itemParentId === newParentId) {
        // Get all items in target parent (excluding the one being moved)
        const siblingItems = menu.items
          .filter(i => 
            (i.parentId?.toString() || null) === newParentId &&
            i._id !== active.id
          )
          .sort((a, b) => a.order - b.order);

        // Find this item's index among siblings
        const itemIndex = siblingItems.findIndex(i => i._id === item._id);
        
        // Calculate new order: if before insertion point, keep; if after, shift up by 1
        const recalculatedOrder = itemIndex < newOrder ? itemIndex : itemIndex + 1;

        return {
          id: item._id,
          order: recalculatedOrder,
          parentId: item.parentId || null
        };
      }

      // Items in other parents unchanged
      return {
        id: item._id,
        order: item.order,
        parentId: item.parentId || null
      };
    });

    try {
      const response = await api.post(`/menus/${id}/reorder`, { items: updates });
      setMenu(response.data);
      toast.success('Menü öğesi başarıyla taşındı!');
    } catch (error) {
      console.error('Failed to reorder items:', error);
      toast.error('Sıralama güncellenemedi: ' + error.message);
    }
  };

  const handleDragCancel = () => {
    setActiveId(null);
    setOverId(null);
    setDropZonePosition(null);
  };

  // Build tree structure for display
  const buildTree = (items, parentId = null) => {
    return items
      .filter(item => {
        const itemParentId = item.parentId ? item.parentId.toString() : null;
        return itemParentId === (parentId ? parentId.toString() : null);
      })
      .sort((a, b) => a.order - b.order)
      .map(item => ({
        ...item,
        children: buildTree(items, item._id)
      }));
  };

  // Sortable Menu Item Component
  const SortableMenuItem = ({ item, level = 0 }) => {
    const {
      attributes,
      listeners,
      setNodeRef,
      transform,
      transition,
      isDragging,
    } = useSortable({ id: item._id });

    const style = {
      transform: CSS.Transform.toString(transform),
      transition,
      opacity: isDragging ? 0.5 : 1,
      marginLeft: `${level * 24}px`,
    };

    const hasChildren = item.children && item.children.length > 0;
    const isCollapsed = collapsedItems[item._id];
    const isOver = overId === item._id;

    return (
      <div key={item._id} className={`relative ${isOver ? 'mb-4' : 'mb-2'}`}>
        {/* Drop zone indicator - BEFORE (üst kısım) - only for sibling mode */}
        {isOver && activeId && dropZonePosition === 'sibling' && (
          <div className="mb-2 h-1 bg-gradient-to-r from-blue-400 via-blue-500 to-blue-300 rounded-full shadow-md animate-pulse"></div>
        )}
        
        <div className={`${isOver && dropZonePosition === 'sibling' ? 'ring-2 ring-blue-200 rounded-lg' : ''}`}>
          <div
            ref={setNodeRef}
            style={style}
            className={`flex items-center gap-2 p-3 bg-white border rounded-lg hover:bg-gray-50 transition-all ${
              isOver && dropZonePosition === 'sibling' ? 'border-blue-500 bg-blue-50 shadow-md' : 'border-gray-200'
            } ${isOver && dropZonePosition === 'child' ? 'border-green-500 bg-green-50 shadow-md ring-2 ring-green-200' : ''} ${isDragging ? 'shadow-lg' : ''}`}
          >
          <div {...attributes} {...listeners} className="cursor-move touch-none">
            <GripVertical size={16} className="text-gray-400" />
          </div>

          {hasChildren && (
            <button
              onClick={() => toggleCollapse(item._id)}
              className="text-gray-400 hover:text-gray-600"
            >
              {isCollapsed ? (
                <ChevronRight size={16} />
              ) : (
                <ChevronDown size={16} />
              )}
            </button>
          )}

          <div className="flex-1">
            <div className="flex items-center gap-2">
              <span className="font-medium text-gray-900">{item.title}</span>
              {!item.isVisible && (
                <span className="text-xs px-2 py-0.5 bg-gray-100 text-gray-600 rounded">Gizli</span>
              )}
              {level > 0 && (
                <span className="text-xs px-2 py-0.5 bg-blue-100 text-blue-600 rounded">Alt Menü</span>
              )}
            </div>
            <div className="text-sm text-gray-500 truncate">
              {item.type === 'custom' && item.url}
              {item.type === 'external' && item.url}
              {item.type !== 'custom' && item.type !== 'external' && `${item.type}: ${item.reference?.id}`}
            </div>
          </div>

          <div className="flex gap-2">
            {level > 0 && (
              <button
                onClick={async () => {
                  try {
                    const updates = menu.items.map(i => ({
                      id: i._id,
                      order: i._id === item._id ? 0 : i.order,
                      parentId: i._id === item._id ? null : (i.parentId || null)
                    }));
                    const response = await api.post(`/menus/${id}/reorder`, { items: updates });
                    setMenu(response.data);
                    toast.success('Menü öğesi ana menüye taşındı!');
                  } catch (error) {
                    toast.error('Taşıma başarısız: ' + error.message);
                  }
                }}
                className="text-purple-600 hover:text-purple-900"
                title="Ana menüye çıkar"
              >
                <ArrowUpToLine size={16} />
              </button>
            )}
            <button
              onClick={() => handleEditItem(item)}
              className="text-blue-600 hover:text-blue-900"
              title="Düzenle"
            >
              <Edit2 size={16} />
            </button>
            <button
              onClick={() => handleDeleteItem(item._id)}
              className="text-red-600 hover:text-red-900"
              title="Sil"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>

        {hasChildren && !isCollapsed && (
          <div className="mt-1">
            {item.children.map(child => (
              <SortableMenuItem key={child._id} item={child} level={level + 1} />
            ))}
          </div>
        )}

        {/* Drop zone indicator - AFTER (bottom) - only for sibling mode */}
        {isOver && activeId && dropZonePosition === 'sibling' && (
          <div className="mt-2 h-1 bg-gradient-to-r from-blue-300 via-blue-500 to-blue-400 rounded-full shadow-md animate-pulse"></div>
        )}
        
        {/* Drop zone indicator - CHILD mode (inside item) */}
        {isOver && activeId && dropZonePosition === 'child' && (
          <div className="mt-2 ml-2 p-2 border-2 border-dashed border-green-400 rounded-lg bg-green-50 text-xs text-green-700 font-medium">
            ➕ Alt menü olarak ekle
          </div>
        )}
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  const tree = buildTree(menu.items);

  return (
    <div className="mx-auto max-w-7xl p-4 sm:p-6">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <Link to="/menus" className="text-gray-600 hover:text-gray-900">
            <ArrowLeft size={24} />
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              {isNew ? 'Yeni Menü' : 'Menüyü Düzenle'}
            </h1>
            <p className="text-gray-500 mt-1">
              {isNew ? 'Yeni bir menü oluşturun' : `Düzenleniyor: ${menu.name}`}
            </p>
          </div>
        </div>
        
        <button
          onClick={handleSave}
          disabled={saving}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
        >
          <Save size={20} />
          {saving ? 'Kaydediliyor...' : 'Kaydet'}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left: Basic Info */}
        <div className="space-y-6 lg:col-span-1">
          <div className="bg-white rounded-lg shadow-sm p-6">
            <h2 className="text-lg font-semibold mb-4">Temel Bilgiler</h2>
            
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  İsim *
                </label>
                <input
                  type="text"
                  value={menu.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    setMenu({
                      ...menu,
                      name,
                      slug: isNew ? generateSlug(name) : menu.slug
                    });
                  }}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                  placeholder="Ana Menü"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Slug *
                </label>
                <input
                  type="text"
                  value={menu.slug}
                  onChange={(e) => setMenu({ ...menu, slug: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                  placeholder="ana-menu"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Konum
                </label>
                <select
                  value={menu.location}
                  onChange={(e) => setMenu({ ...menu, location: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                >
                  <option value="header">Üst Menü</option>
                  <option value="footer">Alt Menü</option>
                  <option value="sidebar">Yan Menü</option>
                  <option value="mobile">Mobil Menü</option>
                  <option value="custom">Özel</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Durum
                </label>
                <select
                  value={menu.status}
                  onChange={(e) => setMenu({ ...menu, status: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                >
                  <option value="draft">Taslak</option>
                  <option value="active">Aktif</option>
                  <option value="archived">Arşivlendi</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Açıklama
                </label>
                <textarea
                  value={menu.description}
                  onChange={(e) => setMenu({ ...menu, description: e.target.value })}
                  rows={3}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                  placeholder="Bu menüyü açıklayın..."
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right: Menu Items */}
        <div className="min-w-0 lg:col-span-2">
          <div className="bg-white rounded-lg shadow-sm p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Menü Öğeleri</h2>
                <p className="text-xs text-gray-500 mt-1">
                  Sürükle-bırak ile sıralayın ve iç içe menü yapısı oluşturun
                </p>
              </div>
              <button
                onClick={handleAddItem}
                disabled={isNew}
                className="flex items-center gap-2 px-3 py-2 text-sm bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 disabled:opacity-50"
              >
                <Plus size={18} />
                Öğe Ekle
              </button>
            </div>

            {!isNew && tree.length > 0 && (
              <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                <div className="flex items-start gap-2">
                  <div className="text-blue-600 mt-0.5">
                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                    </svg>
                  </div>
                  <div className="text-sm text-blue-800">
                    <p className="font-medium mb-1">Nasıl Kullanılır?</p>
                    <ul className="space-y-1 text-xs">
                      <li>• Menü öğelerini sürükleyip başka öğelerin üzerine bırakarak alt menü oluşturun</li>
                      <li>• {ChevronDown && <span className="inline-flex"><ChevronDown size={12} /></span>} butonu ile alt menüleri açıp kapatın</li>
                      <li>• <ArrowUpToLine className="inline" size={12} /> butonu ile alt menüyü ana menüye çıkarın</li>
                      <li>• Maksimum {menu.meta?.maxDepth || 3} seviye derinlik desteklenir</li>
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {isNew ? (
              <div className="text-center py-12 text-gray-500">
                <p>Önce menüyü kaydedin, sonra öğe ekleyebilirsiniz.</p>
              </div>
            ) : tree.length === 0 ? (
              <div className="text-center py-12 text-gray-500">
                <p className="mb-4">Henüz menü öğesi yok.</p>
                <button
                  onClick={handleAddItem}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                >
                  <Plus size={20} />
                  İlk Öğeyi Ekle
                </button>
              </div>
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragStart={handleDragStart}
                onDragOver={handleDragOver}
                onDragEnd={handleDragEnd}
                onDragCancel={handleDragCancel}
              >
                <SortableContext
                  items={menu.items.map(item => item._id)}
                  strategy={verticalListSortingStrategy}
                >
                  <div className="space-y-2">
                    {tree.map(item => (
                      <SortableMenuItem key={item._id} item={item} />
                    ))}
                  </div>
                </SortableContext>

                <DragOverlay>
                  {activeId ? (
                    <div className="p-3 bg-white border-2 border-blue-500 rounded-lg shadow-xl">
                      <div className="font-medium text-gray-900">
                        {menu.items.find(item => item._id === activeId)?.title}
                      </div>
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
            )}
          </div>
        </div>
      </div>

      {/* Menu Item Form Modal */}
      {showItemForm && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black bg-opacity-50 p-0 sm:items-center sm:p-4">
          <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-t-xl bg-white p-4 sm:rounded-lg sm:p-6">
            <h3 className="text-lg font-semibold mb-4">
              {editingItem._id ? 'Menü Öğesini Düzenle' : 'Yeni Menü Öğesi'}
            </h3>
            
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Başlık *
                </label>
                <input
                  type="text"
                  value={editingItem.title}
                  onChange={(e) => setEditingItem({ ...editingItem, title: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                  placeholder="Ana Sayfa"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Tip
                </label>
                <select
                  value={editingItem.type}
                  onChange={(e) => setEditingItem({ ...editingItem, type: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                >
                  <option value="custom">Özel URL</option>
                  <option value="external">Harici Link</option>
                  <option value="page">Sayfa</option>
                  <option value="category">Kategori</option>
                  <option value="content">İçerik</option>
                  <option value="form">Form</option>
                </select>
              </div>

              {(editingItem.type === 'custom' || editingItem.type === 'external') && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    URL *
                  </label>
                  <input
                    type="text"
                    value={editingItem.url}
                    onChange={(e) => setEditingItem({ ...editingItem, url: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                    placeholder={editingItem.type === 'external' ? 'https://example.com' : '/about'}
                  />
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Hedef
                </label>
                <select
                  value={editingItem.target}
                  onChange={(e) => setEditingItem({ ...editingItem, target: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                >
                  <option value="_self">Aynı pencere</option>
                  <option value="_blank">Yeni pencere</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  CSS Sınıfları
                </label>
                <input
                  type="text"
                  value={editingItem.cssClasses || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, cssClasses: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                  placeholder="menu-item-home active"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Üst Menü
                </label>
                <select
                  value={editingItem.parentId || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, parentId: e.target.value || null })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                >
                  <option value="">-- Ana Menü Öğesi --</option>
                  {menu.items
                    .filter(item => item._id !== editingItem._id) // Kendi kendinin altı olamaz
                    .map(item => (
                      <option key={item._id} value={item._id}>
                        {item.title}
                      </option>
                    ))}
                </select>
                <p className="text-xs text-gray-500 mt-1">
                  Bu öğeyi başka bir menü öğesinin altında göstermek için üst menüyü seçin
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Açıklama
                </label>
                <input
                  type="text"
                  value={editingItem.description || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, description: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                  placeholder="Ana sayfaya git"
                />
                <p className="text-xs text-gray-500 mt-1">
                  Geniş menülerde başlığın altında görünür
                </p>
              </div>

              <MenuIconFields item={editingItem} onChange={(change) => setEditingItem((current) => ({ ...current, ...change }))} />

              <div>
                <label htmlFor="menuItemBadge" className="block text-sm font-medium text-gray-700 mb-2">
                  Etiket
                </label>
                <input
                  id="menuItemBadge"
                  type="text"
                  maxLength={24}
                  value={editingItem.badge || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, badge: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                  placeholder="Yeni"
                />
              </div>

              <div className="flex items-center">
                <input
                  type="checkbox"
                  id="highlight"
                  checked={Boolean(editingItem.highlight)}
                  onChange={(e) => setEditingItem({ ...editingItem, highlight: e.target.checked })}
                  className="mr-2"
                />
                <label htmlFor="highlight" className="text-sm text-gray-700">
                  Menüde öne çıkar
                </label>
              </div>

              <div className="flex items-center">
                <input
                  type="checkbox"
                  id="isVisible"
                  checked={editingItem.isVisible}
                  onChange={(e) => setEditingItem({ ...editingItem, isVisible: e.target.checked })}
                  className="mr-2"
                />
                <label htmlFor="isVisible" className="text-sm text-gray-700">
                  Görünür
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6">
              <button
                onClick={() => {
                  setShowItemForm(false);
                  setEditingItem(null);
                }}
                className="px-4 py-2 text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50"
              >
                İptal
              </button>
              <button
                onClick={handleSaveItem}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
              >
                Kaydet
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
