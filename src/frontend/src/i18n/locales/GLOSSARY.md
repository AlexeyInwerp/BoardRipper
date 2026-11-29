# Glossary

One row per term. The fill script pastes this table into every translation
request; a vetter changes a term here first, then re-fills. Keep rows short.

**Chinese column (2026-11-29):** taken from what Chinese repair technicians
actually use — the XZZ / 鑫智造 client manual (`PC 客户端说明书`, the most used
boardview tool in phone and laptop repair), 迅维 (chinafix) tutorials and the
BoardViewer (万能点位图) guides — not from EDA textbooks. The yueqihe fork's
dictionary was the first seed; where it disagreed with the trade (板图 for a
boardview, 网络 for a net) the trade word wins. Simplified Chinese; no
Traditional variants.

| English | de | zh-CN | ru | Note |
|---|---|---|---|---|
| boardview (file / drawing) | Boardview | 点位图 | бордвью | THE trade word (XZZ, BoardViewer, chinafix). Never 板图 / 板视图 |
| board (the PCB) | Platine | 电路板 | плата | 主板 when a mainboard is meant; never 面板 / 白板 / 棋盘 / 委员会 |
| board (file) | Board | 点位图文件 | файл платы | "open a board" = 打开点位图 |
| schematic (PDF) | Schaltplan | 原理图 | схема | also 电路图 in speech; 图纸 = any drawing |
| component / part | Bauteil | 元件 | компонент | 元器件 is the formal variant |
| reference designator (refdes) | Referenz | 位号 | позиционное обозначение | U1, C203 — never translated themselves |
| pin | Pin | 引脚 | вывод | 脚位 = the pad position; never 针 |
| pad | Pad | 焊盘 | контактная площадка | |
| net | Netz | 信号 | цепь | technicians say 信号 (signal); 网络 is the EDA word, 网表 = netlist |
| highlight (a net) | hervorheben | 高亮 | подсветить | 高亮显示 |
| trace | Leiterbahn | 走线 | дорожка | copper traces = 铜皮走线 |
| layer / inner layer | Lage | 板层 / 第 N 层 | слой | XZZ counts layers from the top face |
| via | Via | 过孔 | переходное отверстие | |
| copper pour / surface | Kupferfläche | 覆铜 | полигон | 铜皮 in speech |
| silkscreen | Bestückungsdruck | 丝印 | шелкография | |
| outline | Umriss | 外形 | контур | 电路板外形; 轮廓 for a part's outline |
| top / bottom (side) | Oberseite / Unterseite | 顶层 / 底层 | верх / низ | also 正面 / 反面 in speech |
| flip (to the other side) | wenden | 翻面 | перевернуть | 翻转 = flip in general |
| mirror | spiegeln | 镜像 | отразить | 水平镜像 (XZZ, for BGA measuring) |
| rotate CW / CCW | rechts / links drehen | 顺时针旋转 / 逆时针旋转 | повернуть вправо / влево | XZZ: 顺转 90 度 / 逆转 90 度 |
| zoom in / out | vergrößern / verkleinern | 放大 / 缩小 | приблизить / отдалить | |
| zoom to fit | einpassen | 适应窗口 | по размеру окна | XZZ: 填充窗口; PDF: 合适页面 |
| pan | verschieben | 平移 | сдвиг | 拖动 = drag |
| test point | Testpunkt | 测试点 | тестовая точка | TP 点 |
| diode reading / value | Diodenwert | 二极体值 | диодный замер | the trade word everywhere (XZZ, chinafix); 二极管值 is understood |
| resistance to ground | Widerstand gegen Masse | 对地阻值 | сопротивление на землю | 阻值 = resistance value |
| voltage (reading) | Spannung | 电压 | напряжение | |
| connected components | verbundene Bauteile | 相连元件 | связанные компоненты | XZZ menu: 查看所有连接点 |
| annotation / note | Anmerkung | 标注 | пометка | XZZ: 单点标注 / 多点标注 |
| jump to (PDF ↔ board) | springen zu | 跳转 | перейти | XZZ: 点位图跳转 PDF |
| search / find | suchen | 搜索 / 查找 | поиск / найти | 模糊搜索 = fuzzy search |
| find next | weiter | 查找下一个 | найти далее | PDF reader |
| select (a part) | auswählen | 选中 | выбрать | |
| library | Bibliothek | 资料库 | библиотека | the file library; XZZ: 目录 (tree), 收藏夹 (favourites) |
| worklist | Arbeitsliste | 工作清单 | рабочий список | |
| Butterfly (mode) | Butterfly | 蝴蝶模式 | режим «бабочка» | product word, keep; explain as 顶底层并排 |
| ribbon (the board's control bar) | Leiste | 工具栏 | панель | |
| sidebar | Seitenleiste | 侧边栏 | боковая панель | |
| tab (panel tab) | Tab | 选项卡 | вкладка | |
| settings | Einstellungen | 设置 | настройки | |
| colour scheme | Farbschema | 配色 | цветовая схема | XZZ: 配色设置 |
| notice / toast | Hinweis | 提示 | уведомление | |
| update (software) | Update | 更新 | обновление | |
| release / version | Version | 版本 | версия | |
| file / folder | Datei / Ordner | 文件 / 文件夹 | файл / папка | |
| open (a file) | öffnen | 打开 | открыть | |
| undo / redo | rückgängig / wiederholen | 撤销 / 重做 | отменить / повторить | |
| page (PDF) | Seite | 页 | страница | 前一页 / 后一页, 页码 |
