//@ts-check
'use strict'

import { Dataset } from 'gridviz'
import { fromUrl, BaseDecoder, Pool, GeoTIFFImage } from 'geotiff'



// The tiles that are loaded are cached, so that going back to a place needs no new request.
// take a lot of memory (the education grid of the Statistical Atlas reached 1.5 GB after some minutes of panning and zooming), so the
// number of cells kept by all the TiledParquetGrid together is limited (TiledParquetGrid.maxCachedCells): when there are more, the tiles
// that were used the longest time ago are dropped, and loaded again if the map needs them. The tiles of the view on the screen, and
// those used in the last KEEP_MS ms, are never dropped.
const KEEP_MS = 3000
/** All the tiles kept, of every dataset. */
const keptTiles = new Set()
let keptCells = 0
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
/** How many times the request of each tile has failed with no answer */
const tileFailures = new Map()

const pool = new Pool();


/**
 * A dataset composed of a COGeo file.
 * @see https://www.cogeo.org/
 *
 * @module dataset
 * @author Joseph Davies, Julien Gaffuri
 */
export class COGeo extends Dataset {
    /**
     * @param {import('gridviz').Map} map
     * @param {string} url
     * @param {number} resolution Initial resolution; the COG pixel size is used after loading.
     * @param {{
     *  preprocess?:function(object):boolean,
     *  bands?:number[],
     *  headers?:Record<string,string>,
     *  credentials?:RequestCredentials,
     *  maxRanges?:number,
     *  remoteOptions?:{headers?:Record<string,string>,credentials?:RequestCredentials,maxRanges?:number}
     * }} opts
     */
    constructor(map, url, resolution, opts = {}) {
        super(map, url, resolution, opts)

        // Keep transport settings separate from GridViz options such as preprocessing.
        this.remoteOptions = opts.remoteOptions || opts

        /**
         * The tiff image, loaded from tiff.getImage()
         * @type {GeoTIFFImage | undefined}
         * @private
         */
        this.image

        /**
         * Information on the COGeo file: origin point, resolution, etc.
         *  @type {GridInfo | undefined}
         * @private
         *  */
        this.info

        /** 
         * Flag indicating if the COGeo information has been loaded.
         * @type {string} */
        this.infoLoadingStatus = 'notLoaded'

        /**
         * The cache of the loaded tiles. It is double indexed: by xT and then yT.
         * Example: this.cache[xT][yT] returns the tile at [xT][yT] location.
         * In COG, Y is from top to bottom, so the top left tile is [0][0].
         * @type {object}
         * */
        this.cache = {}

        //launch loading of the COGeo information.
        this.loadInfo()
    }


    /**
     * Load the COGeo information/metadata from the url.
     * Should be run only once, before any data requests.
     * @returns this
     */
    loadInfo() {
        if (!this.info && this.infoLoadingStatus === 'notLoaded') {
            this.infoLoadingStatus = "Loading"
                ; (async () => {
                    try {
                        const remoteOptions = {
                            allowFullFile: false,
                            ...(this.remoteOptions.headers ? { headers: this.remoteOptions.headers } : {}),
                            ...(this.remoteOptions.credentials
                                ? { credentials: this.remoteOptions.credentials }
                                : {}),
                            ...(Number.isInteger(this.remoteOptions.maxRanges)
                                ? { maxRanges: this.remoteOptions.maxRanges }
                                : {}),
                        }
                        const tiff = await fromUrl(this.url, remoteOptions)
                        //console.log(`COGeo file ${this.url} opened successfully.`)

                        //TODO deal with case when several images ?
                        //const imageCount = await this.tiff.getImageCount()
                        //console.log(`COGeo file ${this.url} contains ${imageCount} image(s).`)

                        this.image = await tiff.getImage(0)

                        //console.log(`COGeo image size: ${image.getWidth()} x ${image.getHeight()}`)

                        //TODO
                        //check it is tiled
                        //const fd = image.fileDirectory
                        //console.log(fd)
                        //const isTiled = fd.TileWidth !== undefined
                        // false => striped TIFF, not a proper COG
                        //if (!isTiled) throw new Error('COGeo image must be tiled.')

                        //get tiling scheme and check tiles are square
                        const tileWidth = this.image.getTileWidth()
                        const tileHeight = this.image.getTileHeight()
                        if (tileWidth != tileHeight) throw new Error(`COGeo image tiles must be square: ${tileWidth} x ${tileHeight}.`)
                        this.tileSize = tileWidth
                        const width = this.image.getWidth()
                        const height = this.image.getHeight()

                        const tilesX = Math.ceil(width / tileWidth)
                        const tilesY = Math.ceil(height / tileHeight)

                        //console.log(`COGeo image tiles: ${tilesX} x ${tilesY} (${tileWidth} x ${tileHeight})`)

                        //const bbox = image.getBoundingBox()   // [minX, minY, maxX, maxY]
                        //console.log(bbox)

                        // top left corner
                        const [originX, originY] = this.image.getOrigin()
                        //console.log(`COGeo origin: ${originX}, ${originY}`)

                        const [resolutionX, resolutionY] = this.image.getResolution()
                        validateRaster(resolutionX, resolutionY, this.image)
                        const resolution = Math.abs(resolutionX)
                        //console.log(resolution)

                        const noData = this.image.getGDALNoData()
                        //console.log(noData)
                        //console.log('COGeo metadata loaded from ' + this.url)

                        // store info
                        this.info = {
                            tileSizeCell: tileWidth,
                            originPoint: { x: originX, y: originY },
                            resolutionGeo: resolution,
                            tilingBounds: { xMin: 0, yMin: 0, xMax: tilesX, yMax: tilesY },
                            noData: noData
                        }
                        //console.log(this.info)

                        this.infoLoadingStatus = 'loaded'
                        if (this.map) this.map.redraw()
                    } catch (error) {
                        console.error('Could not load metadata from ' + this.url)
                        console.error(error)
                        this.infoLoadingStatus = 'failed'
                    }
                })()
        }
        return this
    }


    /**
     * Compute a tiling envelope from a geographical envelope.
     * This is the function to use to know which tiles to download for a geographical view.
     */
    getTilingEnvelope(e) {
        if (!this.info) {
            this.loadInfo()
            return
        }

        //top left corner
        const po = this.info.originPoint,
            r = this.info.resolutionGeo,
            s = this.info.tileSizeCell

        return {
            xMin: Math.floor((e.xMin - po.x) / (r * s)),
            xMax: Math.floor((e.xMax - po.x) / (r * s)),
            yMin: Math.floor(-(e.yMax - po.y) / (r * s)),
            yMax: Math.floor(-(e.yMin - po.y) / (r * s)),
        }
    }


    /** @returns {this} */
    getData(extGeo = undefined) {

        //check if info has been loaded
        if (!this.info) return this

        //console.log(`COGeo getData() extGeo: ${extGeo.xMin},${extGeo.yMin} - ${extGeo.xMax},${extGeo.yMax}`)

        //tiles within the scope
        const tb = this.getTilingEnvelope(extGeo)
        if (!tb) return this

        //console.log(`COGeo getData() tiling envelope: ${tb.xMin},${tb.yMin} - ${tb.xMax},${tb.yMax}`)

        //grid bounds
        const gb = this.info.tilingBounds

        //console.log(`COGeo getData() grid bounds: ${gb.xMin},${gb.yMin} - ${gb.xMax},${gb.yMax}`)

        for (let xT = Math.max(tb.xMin, gb.xMin); xT <= Math.min(tb.xMax, gb.xMax); xT++) {
            for (let yT = Math.max(tb.yMin, gb.yMin); yT <= Math.min(tb.yMax, gb.yMax); yT++) {

                // prepare cache
                if (!this.cache[xT]) this.cache[xT] = {}

                // check if tile is in the cache
                let tile = this.cache[xT][yT]

                // tile exists in the cache
                if (tile) {
                    // if tile not "failed" then mark as used now
                    if (typeof tile === 'object') tile.lastUsed = now()
                    continue
                }

                // mark tile as loading
                this.cache[xT][yT] = "loading";

                // and launch http request to load it.
                const ts = this.info.tileSizeCell;
                (async () => {
                    try {
                        //load tile from COGeo file

                        //TODO
                        //index = yT * info.xTiles + xT.
                        console.log(`COGeo loading tile ${xT},${yT}`)

                        //TODO
                        //const data = await this.readTile(xT, yT, { pool, crop: true })
                        //console.log(data)

                        // Pixel window aligned on the tile: [left, top, right, bottom]
                        const window = [xT * ts, yT * ts, (xT + 1) * ts, (yT + 1) * ts];
                        //console.log(window)

                        // One typed array per band, already decompressed
                        const data = await this.image.readRasters({ window });
                        //console.log(data)

                        const tile = this.makeTileFromCOGData(data, xT, yT, window)
                        console.log(tile)

                        this.cache[xT][yT] = tile

                    } catch (error) {
                        console.error(`COGeo failed to load tile ${xT},${yT} from ${this.url}`)
                        console.error(error)
                        this.cache[xT][yT] = 'failed'
                    }
                })()
            }
        }
        return this
    }

    //TODO: adapt for COG image
    makeTileFromCOGData(data, xT, yT, window) {

        const tile = {}
        /** @type {number} */
        tile.x = xT
        /** @type {number} */
        tile.y = yT

        const r = this.info.resolutionGeo
        const s = this.info.tileSizeCell

        //const bandsNb = data.len

        tile.extGeo = {
            xMin: this.info.originPoint.x + r * s * tile.x,
            xMax: this.info.originPoint.x + r * s * (tile.x + 1),
            yMin: this.info.originPoint.y + r * s * tile.y,
            yMax: this.info.originPoint.y + r * s * (tile.y + 1),
        }

        const [left, top] = window;
        const originX = this.info?.originPoint.x;
        const originY = this.info?.originPoint.y;

        const [resX, resY] = this.image?.getResolution();
        // resY is negative for north-up images
        const imageWidth = this.image?.getWidth();
        const imageHeight = this.image?.getHeight();

        // NoData value declared in the file, or null if there is none
        let noData = this.image?.getGDALNoData();
        // Float32 bands store a rounded version of the declared value
        const noDataPerBand = data.map(band =>
            noData !== null && band instanceof Float32Array ? Math.fround(noData) : noData
        );

        tile.cells = []

        for (let row = 0; row < data.height; row++) {
            const imageRow = top + row;
            if (imageRow < 0 || imageRow >= imageHeight) continue;
            // padding outside the image

            // Lower edge of the cell (also correct if resY is positive)
            const y = originY + Math.min(imageRow * resY, (imageRow + 1) * resY);

            for (let col = 0; col < data.width; col++) {
                const imageCol = left + col;
                if (imageCol < 0 || imageCol >= imageWidth) continue;

                const cell = { x: originX + imageCol * resX, y };
                const i = row * data.width + col;
                let hasValue = false;

                for (let b = 0; b < data.length; b++) {
                    const value = data[b][i];
                    // Object.is also matches NaN with NaN
                    const isNoData = Number.isNaN(value) ||
                        (noDataPerBand[b] !== null && (value === noDataPerBand[b] || Object.is(value, noDataPerBand[b])));

                    cell[`band${b + 1}`] = isNoData ? undefined : value;
                    if (!isNoData) hasValue = true;
                }

                if (hasValue) tile.cells.push(cell);
            }
        }

        tile.lastUsed = now()
        return tile
    }




    /**
     * Fill the view cache with all cells which are within a geographical envelope.
    /** @param {{xMin:number,xMax:number,yMin:number,yMax:number}} extGeo
     */
    updateViewCache(extGeo) {
        //
        this.cellsViewCache = []

        //check if info has been loaded
        if (!this.info) return

        //tiles within the scope
        const tb = this.getTilingEnvelope(extGeo)
        if (!tb) return

        //grid bounds
        const gb = this.info.tilingBounds

        for (let xT = Math.max(tb.xMin, gb.xMin); xT <= Math.min(tb.xMax, gb.xMax); xT++) {
            if (!this.cache[xT]) continue
            for (let yT = Math.max(tb.yMin, gb.yMin); yT <= Math.min(tb.yMax, gb.yMax); yT++) {
                //get tile
                /** @type {object} */
                const tile = this.cache[xT][yT]
                if (!tile || typeof tile === 'string') continue
                tile.lastUsed = now()

                //get cells
                //this.cellsViewCache = this.cellsViewCache.concat(tile.cells)

                for (const cell of tile.cells) {
                    if (+cell.x + this.resolution < extGeo.xMin) continue
                    if (+cell.x - this.resolution > extGeo.xMax) continue
                    if (+cell.y + this.resolution < extGeo.yMin) continue
                    if (+cell.y - this.resolution > extGeo.yMax) continue
                    this.cellsViewCache.push(cell)
                }
            }
        }
    }
}



function validateRaster(resolutionX, resolutionY, image) {
    // GridViz requires uniformly spaced, square pixels and rejects affine rotations.
    const cellWidth = Math.abs(resolutionX)
    const cellHeight = Math.abs(resolutionY)
    if (!Number.isFinite(cellWidth) || !Number.isFinite(cellHeight) || cellWidth <= 0 || cellHeight <= 0)
        throw new Error('COGeo pixel dimensions must be finite and greater than zero.')
    if (Math.abs(cellWidth - cellHeight) > Math.max(cellWidth, cellHeight) * 1e-9)
        throw new Error('GridViz requires square COGeo pixels.')
    const transformation = image.getFileDirectory().getValue('ModelTransformation')
    if (
        transformation &&
        (Math.abs(transformation[1]) > cellWidth * 1e-12 ||
            Math.abs(transformation[4]) > cellHeight * 1e-12)
    )
        throw new Error('Rotated COGeo images are not supported.')
}





/** @typedef {{ tileSizeCell: number, originPoint: {x:number,y:number}, resolutionGeo: number, tilingBounds:{xMin:number,yMin:number,xMax:number,yMax:number}, noData:number|null }} GridInfo */
