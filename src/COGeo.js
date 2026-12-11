//@ts-check
'use strict'

import { Dataset } from 'gridviz'
import { fromUrl } from 'geotiff'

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
         * The grid info object, from the info.json file.
         *  @type {GridInfo | undefined}
         * @private
         *  */
        this.info = undefined

        /** @type {string} */
        this.infoLoadingStatus = 'notLoaded'

        /**
         * The cache of the loaded tiles. It is double indexed: by xT and then yT.
         * Example: this.cache[xT][yT] returns the tile at [xT][yT] location.
         * @type {object}
         * */
        this.cache = {}

        //launch loading
        this.loadInfo()
    }


    /**
     * Load the dataset metadata from the url.
     * Should be run only once, before any data requests.
     * @returns this
     */
    loadInfo() {
        if (!this.info && this.infoLoadingStatus === 'notLoaded') {
            ;(async () => {
                try {
                    // GeoTIFF range requests need to avoid downloading the whole file.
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
                    const imageCount = await tiff.getImageCount()
                    //console.log(`COGeo file ${this.url} contains ${imageCount} image(s).`)

                    const image = await tiff.getImage()

                    //console.log(`COGeo image size: ${image.getWidth()} x ${image.getHeight()}`)

                    //TODO
                    //check it is tiled
                    //const fd = image.fileDirectory
                    //console.log(fd)
                    //const isTiled = fd.TileWidth !== undefined
                    // false => striped TIFF, not a proper COG
                    //if (!isTiled) throw new Error('COGeo image must be tiled.')

                    //get tiling scheme and check tiles are square
                    const tileWidth  = image.getTileWidth()
                    const tileHeight = image.getTileHeight()
                    if(tileWidth != tileHeight) throw new Error(`COGeo image tiles must be square: ${tileWidth} x ${tileHeight}.`)
                    this.tileSize = tileWidth
                    const width = image.getWidth()
                    const height = image.getHeight()

                    const tilesX = Math.ceil(width / tileWidth)
                    const tilesY = Math.ceil(height / tileHeight)

                    //console.log(`COGeo image tiles: ${tilesX} x ${tilesY} (${tileWidth} x ${tileHeight})`)

                    //const bbox = image.getBoundingBox()   // [minX, minY, maxX, maxY]
                    //console.log(bbox)

                    const [originX, originY] = await image.getOrigin()
                    //console.log(`COGeo origin: ${originX}, ${originY}`)

                    const [resolutionX, resolutionY] = image.getResolution()
                    validateRaster(resolutionX, resolutionY, image)
                    const resolution = Math.abs(resolutionX)
                    //console.log(resolution)

                    const noData = image.getGDALNoData()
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
                    console.log(this.info)

                    this.infoLoadingStatus = 'loaded'
                    if (this.map) this.map.redraw()
                } catch (error) {
                    console.error('Could not load metadata from ' + this.url)
                    console.error(error)
                    this.infoLoadingStatus = 'failed'
                }
            })()

            /*
            const request = { dataset: this, kind: 'info', url: this.url + 'info.json' }
            const finish = this.map && this.map.beginGridLoad ? this.map.beginGridLoad(request) : undefined
            ; (async () => {
                try {
                    const data = await json(this.url + 'info.json')
                    this.info = data
                    this.resolution = data.resolutionGeo
                    this.infoLoadingStatus = 'loaded'
                    this.map.redraw()
                    if (finish) finish('loaded')
                } catch (error) {
                    //mark as failed
                    this.infoLoadingStatus = 'failed'
                    if (finish) finish('error', error)
                }
            })()*/
        } else if ((this.infoLoadingStatus === 'loaded' || this.infoLoadingStatus === 'failed'))
            this.map.redraw()
        return this
    }



    /** @returns {this} */
    getData(extGeo = undefined) {

        //TODO

        /*
        if (this.infoLoadingStatus === 'notLoaded') {
            this.loadInfo()
        } else if (this.infoLoadingStatus === 'loaded' && extGeo) {
            this.loadView(extGeo)
        }*/

        return this
    }

    /**
     * @param {{xMin:number,xMax:number,yMin:number,yMax:number}} extGeo
     * @returns {Promise<void>}
     */
    async loadView(extGeo) {




    }


    /** @param {{xMin:number,xMax:number,yMin:number,yMax:number}} extGeo */
    updateViewCache(extGeo) {
        //TODO based on tiles
    }
}



function validateBands(bands, sampleCount) {
    // Zero-based TIFF sample indexes must be valid and unambiguous.
    if (!Array.isArray(bands) || bands.length === 0)
        throw new Error('The bands option must be a non-empty array of zero-based sample indexes.')
    if (bands.some((band) => !Number.isInteger(band) || band < 0 || band >= sampleCount))
        throw new RangeError(`Band indexes must be integers between 0 and ${sampleCount - 1}.`)
    if (new Set(bands).size !== bands.length)
        throw new Error('The bands option must not contain duplicate indexes.')
}

function validateBandNames(bandNames) {
    // Names become GridViz cell properties, so they must be unique and cannot shadow coordinates.
    if (new Set(bandNames).size !== bandNames.length)
        throw new Error('COGeo band names must be unique to create cell properties.')
    if (bandNames.some((name) => name === 'x' || name === 'y'))
        throw new Error('COGeo band names cannot be "x" or "y", which are reserved for cell coordinates.')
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









/**
 * @param {any} image
 * @param {{xMin:number,xMax:number,yMin:number,yMax:number}} extGeo
 * @returns {[number,number,number,number]|undefined}
 */
function getClippedBoundingBox(image, extGeo) {
    // Intersect the requested view with the image footprint before converting to pixels.
    const bbox = image.getBoundingBox()
    if (!Array.isArray(bbox) || bbox.length !== 4) return undefined
    const xMin = Math.max(extGeo.xMin, bbox[0])
    const xMax = Math.min(extGeo.xMax, bbox[2])
    const yMin = Math.max(extGeo.yMin, bbox[1])
    const yMax = Math.min(extGeo.yMax, bbox[3])
    if (xMin >= xMax || yMin >= yMax) return undefined
    return [xMin, yMin, xMax, yMax]
}

/** @typedef {{ tileSizeCell: number, originPoint: {x:number,y:number}, resolutionGeo: number, tilingBounds:object, noData:number }} GridInfo */
