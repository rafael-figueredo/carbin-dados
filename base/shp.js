// Lê um shapefile de polígonos: [{ campos, aneis }].
const fs=require('fs');
module.exports=b=>{const d=fs.readFileSync(b+'.dbf'),s=fs.readFileSync(b+'.shp'),n=d.readUInt32LE(4),h=d.readUInt16LE(8),L=d.readUInt16LE(10),F=[];
for(let i=32;d[i]!==13;i+=32)F.push([d.toString('latin1',i,i+11).replace(/\0.*/,''),d[i+16]]);
const enc=fs.existsSync(b+'.cpg')&&/1252|8859/.test(fs.readFileSync(b+'.cpg','latin1'))?'latin1':'utf8',out=[];let p=100;
for(let i=0;i<n;i++){let q=h+i*L+1;const c={};for(const [k,t] of F){c[k]=d.toString(enc,q,q+t).trim();q+=t}
const len=s.readInt32BE(p+4)*2,a=p+8,aneis=[];if(s.readInt32LE(a)===5){const np=s.readInt32LE(a+36),pt=s.readInt32LE(a+40),o=a+44+np*4;for(let k=0;k<np;k++){const i0=s.readInt32LE(a+44+k*4),i1=k+1<np?s.readInt32LE(a+48+k*4):pt,r=[];for(let j=i0;j<i1;j++)r.push([s.readDoubleLE(o+j*16),s.readDoubleLE(o+j*16+8)]);aneis.push(r)}}out.push({campos:c,aneis});p+=8+len}return out};
